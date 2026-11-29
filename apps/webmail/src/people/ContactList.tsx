import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Checkbox from "@mui/material/Checkbox";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { alpha, useTheme } from "@mui/material/styles";
import type { ContactCard, Id, LetterIndexEntry } from "@rustpost/jmap-client";
import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { ContactAvatar } from "./ContactAvatar.tsx";
import { jumpTargets, letterForKey, startsLetter, targetAt } from "./jump.ts";
import { contactName, contactSecondary, isGroup, memberCount, type NameOrder } from "./names.ts";
import { COMMAND_LETTERS } from "./shortcuts.ts";

export interface ContactListHandle {
  focus: () => void;
  scrollTo: (position: number) => void;
}

/** The accessible name of a row, complete without sight (section 7.7). */
export function useRowLabel(order: NameOrder) {
  const { t } = useLingui();
  return (card: ContactCard): string => {
    const name = contactName(card, order) || t`(no name)`;
    if (isGroup(card)) {
      const members = plural(memberCount(card), { one: "# member", other: "# members" });
      return t`${name}, group, ${members}`;
    }
    return [name, ...new Set([contactSecondary(card, name), Object.values(card.emails ?? {})[0]?.address].filter((part): part is string => Boolean(part) && part !== name))].join(", ");
  };
}

interface Props {
  accountId: Id;
  label: string;
  total: number;
  ids: (Id | undefined)[];
  cards: Record<string, ContactCard>;
  letters: LetterIndexEntry[];
  order: NameOrder;
  cardState?: string;
  focusedIndex: number;
  selected: Set<Id>;
  /** Ids waiting for their delete to be sent (undo window). */
  deleting: Set<Id>;
  checkboxes: boolean;
  touch: boolean;
  onFocusIndex: (index: number, extend: boolean) => void;
  onOpen: (index: number) => void;
  onToggle: (id: Id, index: number, range: boolean) => void;
  onLongPress: (id: Id, index: number) => void;
  onRange: (start: number, end: number) => void;
}

const ROW = 60;

export const ContactList = forwardRef<ContactListHandle, Props>(function ContactList(
  { accountId, label, total, ids, cards, letters, order, cardState, focusedIndex, selected, deleting, checkboxes, touch, onFocusIndex, onOpen, onToggle, onLongPress, onRange },
  ref,
) {
  const { t } = useLingui();
  const theme = useTheme();
  const c = theme.m3;
  const listId = useId();
  const virtuoso = useRef<VirtuosoHandle>(null);
  const listbox = useRef<HTMLDivElement>(null);
  const press = useRef<{ timer: number; fired: boolean } | null>(null);
  const [topIndex, setTopIndex] = useState(0);
  const rowLabel = useRowLabel(order);
  const data = Array.from({ length: total }, (_, index) => ids[index] ?? null);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => listbox.current?.focus({ preventScroll: true }),
      scrollTo: (position) => virtuoso.current?.scrollToIndex({ index: position, align: "start" }),
    }),
    [],
  );

  useEffect(() => {
    if (focusedIndex >= 0) virtuoso.current?.scrollIntoView({ index: focusedIndex, behavior: "auto" });
  }, [focusedIndex]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || total === 0) return;
    const move = (index: number) => {
      event.preventDefault();
      onFocusIndex(Math.max(0, Math.min(total - 1, index)), event.shiftKey);
    };
    switch (event.key) {
      case "ArrowDown":
        move(focusedIndex + 1);
        return;
      case "ArrowUp":
        move(focusedIndex <= 0 ? 0 : focusedIndex - 1);
        return;
      case "Home":
        move(0);
        return;
      case "End":
        move(total - 1);
        return;
      case "PageDown":
        move(focusedIndex + 10);
        return;
      case "PageUp":
        move(focusedIndex - 10);
        return;
      case "Enter":
        if (focusedIndex >= 0) {
          event.preventDefault();
          onOpen(focusedIndex);
        }
        return;
      case " ": {
        event.preventDefault();
        const id = ids[focusedIndex];
        if (id) onToggle(id, focusedIndex, event.shiftKey);
        else move(0);
        return;
      }
    }
    // Type-ahead: letters that are not commands, or any letter with Shift.
    if (event.altKey || event.ctrlKey || event.metaKey || Array.from(event.key).length !== 1) return;
    if (!event.shiftKey && COMMAND_LETTERS.has(event.key)) return;
    const letter = letterForKey(letters, event.key);
    if (letter) {
      event.preventDefault();
      event.stopPropagation();
      onFocusIndex(letter.position, false);
    }
  };

  const startPress = (event: PointerEvent, id: Id, index: number) => {
    if (event.pointerType !== "touch") return;
    const timer = window.setTimeout(() => {
      if (press.current) press.current.fired = true;
      onLongPress(id, index);
    }, 500);
    press.current = { timer, fired: false };
  };
  const endPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };

  return (
    <Box sx={{ flex: 1, minHeight: 0, display: "flex" }}>
      <Box
        ref={listbox}
        role="listbox"
        aria-label={label}
        aria-multiselectable="true"
        aria-activedescendant={focusedIndex >= 0 && focusedIndex < total ? `${listId}-${focusedIndex}` : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        sx={{ flex: 1, minWidth: 0, minHeight: 0, outline: "none", "&:focus-visible [data-focused=true]": { outline: `2px solid ${c.primary}`, outlineOffset: -2 } }}
      >
        <Virtuoso
          ref={virtuoso}
          data={data}
          style={{ height: "100%" }}
          increaseViewportBy={{ top: 300, bottom: 600 }}
          rangeChanged={(range) => {
            setTopIndex(range.startIndex);
            onRange(range.startIndex, range.endIndex);
          }}
          itemContent={(index, id) => {
            const card = id ? cards[`${accountId}/${id}`] : undefined;
            const header = startsLetter(letters, index);
            const focused = index === focusedIndex;
            const isSelected = id ? selected.has(id) : false;
            if (!card || !id) {
              return (
                <Box id={`${listId}-${index}`} role="option" aria-selected={false} aria-label={t`Loading`} aria-setsize={total} aria-posinset={index + 1} sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 2, height: ROW }}>
                  <Skeleton variant="circular" width={36} height={36} />
                  <Box sx={{ flex: 1 }}>
                    <Skeleton variant="text" width="50%" />
                    <Skeleton variant="text" width="70%" />
                  </Box>
                </Box>
              );
            }
            const name = contactName(card, order) || t`(no name)`;
            const secondary = isGroup(card) ? plural(memberCount(card), { one: "# member", other: "# members" }) : contactSecondary(card, name);
            const pending = deleting.has(id);
            return (
              <Box>
                {header && (
                  <Typography aria-hidden component="div" variant="caption" sx={{ px: 2.5, pt: 1.25, pb: 0.25, fontWeight: 700, color: c.primary }}>
                    {header.letter}
                  </Typography>
                )}
                <Box
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={isSelected || (selected.size === 0 && focused)}
                  aria-label={rowLabel(card)}
                  aria-setsize={total}
                  aria-posinset={index + 1}
                  aria-disabled={pending || undefined}
                  data-focused={focused}
                  onClick={(event) => {
                    if (press.current?.fired) {
                      press.current = null;
                      return;
                    }
                    if (event.shiftKey) onToggle(id, index, true);
                    else if (event.ctrlKey || event.metaKey) onToggle(id, index, false);
                    else {
                      onFocusIndex(index, false);
                      onOpen(index);
                    }
                    listbox.current?.focus({ preventScroll: true });
                  }}
                  onPointerDown={(event) => startPress(event, id, index)}
                  onPointerUp={endPress}
                  onPointerLeave={endPress}
                  onContextMenu={(event) => touch && event.preventDefault()}
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 1.5,
                    px: checkboxes ? 1 : 2,
                    mx: 1,
                    height: ROW,
                    borderRadius: 3,
                    cursor: "pointer",
                    opacity: pending ? 0.5 : 1,
                    backgroundColor: isSelected ? c.secondaryContainer : focused ? alpha(c.onSurface, 0.08) : "transparent",
                    color: isSelected ? c.onSecondaryContainer : c.onSurface,
                    "&:hover": { backgroundColor: isSelected ? c.secondaryContainer : alpha(c.onSurface, 0.06) },
                  }}
                >
                  {checkboxes && (
                    <Checkbox
                      size="small"
                      checked={isSelected}
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggle(id, index, event.shiftKey);
                        listbox.current?.focus({ preventScroll: true });
                      }}
                      slotProps={{ input: { "aria-hidden": true, tabIndex: -1 } as object }}
                      sx={{ p: 0.5 }}
                    />
                  )}
                  <ContactAvatar accountId={accountId} card={card} name={name} state={cardState} />
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Typography noWrap dir="auto" sx={{ fontSize: 14, fontWeight: 600, textDecoration: pending ? "line-through" : undefined, textAlign: "start" }}>
                      {name}
                    </Typography>
                    {secondary && (
                      <Typography noWrap variant="body2" color="text.secondary" dir="auto" sx={{ textAlign: "start" }}>
                        {secondary}
                      </Typography>
                    )}
                  </Box>
                </Box>
              </Box>
            );
          }}
          components={{ Footer: () => <Box sx={{ height: touch ? 88 : 8 }} /> }}
        />
      </Box>
      {letters.length > 1 && (
        <JumpBar
          letters={letters}
          top={topIndex}
          touch={touch}
          onJump={(position) => {
            virtuoso.current?.scrollToIndex({ index: position, align: "start" });
            onFocusIndex(position, false);
            requestAnimationFrame(() => listbox.current?.focus({ preventScroll: true }));
          }}
        />
      )}
    </Box>
  );
});

/**
 * The letters present (from the server), at the inline end; runs of
 * letters share a button when the bar is short (section 7.9).
 */
export function JumpBar({ letters, top, touch, onJump }: { letters: LetterIndexEntry[]; top: number; touch: boolean; onJump: (position: number) => void }) {
  const { t } = useLingui();
  const c = useTheme().m3;
  const bar = useRef<HTMLElement>(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const element = bar.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    setHeight(element.clientHeight);
    return () => observer.disconnect();
  }, []);
  const size = touch ? 44 : 24;
  // Without a layout (tests), every letter gets a button.
  const targets = jumpTargets(letters, height > 0 ? Math.floor(height / size) : letters.length);
  const current = targetAt(targets, top);
  return (
    <Box ref={bar} component="nav" aria-label={t`Jump to letter`} sx={{ width: touch ? 44 : 28, flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start", py: 0.5, overflow: "hidden" }}>
      {targets.map((target) => {
        const count = plural(target.count, { one: "# contact", other: "# contacts" });
        const label = target.label;
        return (
          <ButtonBase
            key={target.label}
            aria-label={t`${label}, ${count}`}
            aria-current={target === current ? "true" : undefined}
            onClick={() => onJump(target.position)}
            sx={{
              width: size,
              minHeight: size,
              flexShrink: 0,
              borderRadius: 999,
              fontSize: target.letters.length > 1 ? 9 : 11,
              fontWeight: target === current ? 800 : 600,
              color: target === current ? c.primary : c.onSurfaceVariant,
              "&:hover": { backgroundColor: alpha(c.onSurface, 0.08) },
              "&.Mui-focusVisible": { outline: `2px solid ${c.primary}` },
            }}
          >
            <Box component="span" dir="auto">
              {label}
            </Box>
          </ButtonBase>
        );
      })}
    </Box>
  );
}
