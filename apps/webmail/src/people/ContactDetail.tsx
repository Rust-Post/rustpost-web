import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import CallOutlinedIcon from "@mui/icons-material/CallOutlined";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import CloseIcon from "@mui/icons-material/Close";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import GroupsOutlinedIcon from "@mui/icons-material/GroupsOutlined";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import PersonAddOutlinedIcon from "@mui/icons-material/PersonAddOutlined";
import Alert from "@mui/material/Alert";
import Autocomplete from "@mui/material/Autocomplete";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import Skeleton from "@mui/material/Skeleton";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { ContactCard, Id } from "@rustpost/jmap-client";
import { Fragment, useEffect, useId, useState, type MouseEvent, type ReactNode } from "react";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { ContactAvatar } from "./ContactAvatar.tsx";
import { addressLines, birthdayText, contextKey, telHref } from "./format.ts";
import { contactName, emailEntries, isGroup, jobTitle, organizationName, preferredEmail, sortedEntries, type NameOrder } from "./names.ts";
import { memberUri, membersPatch, phoneTypeOf } from "./requests.ts";
import { usePeopleState, type PeopleStore } from "./store.ts";

export interface DetailActions {
  onBack?: () => void;
  onEdit?: () => void;
  onMessage: (to: { name: string | null; email: string }[]) => void;
  /** The menu: Add to group, Move to, Export, Delete, Copy to my contacts. */
  onMenu: (anchor: HTMLElement) => void;
  onCopyToMine?: () => void;
  onOpenGroup: (group: ContactCard) => void;
  onAnnounce: (text: string) => void;
  onError: (error: unknown) => void;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 2.5 }}>
      <Typography id={id} component="h3" variant="subtitle2" color="text.secondary" sx={{ mb: 0.75 }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}

/** Text with `http(s)` links made clickable; nothing else becomes markup (section 8). */
export function LinkedText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s<>"]+)/g);
  return (
    <>
      {parts.map((part, index) =>
        /^https?:\/\//.test(part) ? (
          <Link key={index} href={part} target="_blank" rel="noopener noreferrer" dir="ltr">
            {part}
          </Link>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  );
}

export function ContactDetail({
  store,
  accountId,
  card,
  order,
  cardState,
  readOnly,
  directory,
  narrow,
  actions,
}: {
  store: PeopleStore;
  accountId: Id;
  card: ContactCard;
  order: NameOrder;
  cardState?: string;
  readOnly: boolean;
  directory: boolean;
  narrow: boolean;
  actions: DetailActions;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const theme = useTheme();
  const intl = intlLocale(locale);
  const name = contactName(card, order) || t`(no name)`;
  const title = jobTitle(card);
  const organization = organizationName(card);
  const department = (Object.values(card.organizations ?? {})[0]?.units ?? []).map((unit) => unit.name).join(", ");
  const email = preferredEmail(card);
  const phone = sortedEntries(card.phones)[0]?.[1];
  const BackIcon = theme.direction === "rtl" ? ArrowForwardIcon : ArrowBackIcon;
  const [copied, setCopied] = useState<string | null>(null);
  const labels = { work: t`Work`, home: t`Home`, other: t`Other`, mobile: t`Mobile`, fax: t`Fax`, pager: t`Pager` };

  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      actions.onAnnounce(t`Copied to the clipboard`);
    } catch {
      setCopied(null);
    }
  };

  const header = (
    <Box sx={{ display: "flex", flexDirection: narrow ? "column" : "row", alignItems: narrow ? "center" : "flex-start", gap: 2, textAlign: narrow ? "center" : "start" }}>
      <ContactAvatar accountId={accountId} card={card} name={name} state={cardState} size={narrow ? 88 : 72} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography component="h2" variant="h3" dir="auto" sx={{ fontSize: 22, fontWeight: 600, overflowWrap: "anywhere" }}>
          {name}
        </Typography>
        {isGroup(card) ? (
          <Typography color="text.secondary">{t`Group`}</Typography>
        ) : (
          <>
            {title && (
              <Typography color="text.secondary" dir="auto">
                {title}
              </Typography>
            )}
            {(organization || department) && (
              <Typography color="text.secondary" dir="auto">
                {[organization, department].filter(Boolean).join(" · ")}
              </Typography>
            )}
          </>
        )}
      </Box>
    </Box>
  );

  const buttons = !isGroup(card) && (
    <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", justifyContent: narrow ? "center" : "flex-start", mt: 2 }}>
      {email && (
        <Button variant="contained" size={narrow ? "large" : "medium"} startIcon={<MailOutlineIcon />} onClick={() => actions.onMessage([{ name, email }])} sx={{ boxShadow: "none" }}>
          {t`New message`}
        </Button>
      )}
      {phone && (
        <Button variant="outlined" size={narrow ? "large" : "medium"} startIcon={<CallOutlinedIcon />} href={telHref(phone.number)}>
          {t`Call`}
        </Button>
      )}
      {!readOnly && actions.onEdit && (
        <Button variant="outlined" startIcon={<EditOutlinedIcon />} onClick={actions.onEdit}>
          {t`Edit`}
        </Button>
      )}
      {readOnly && actions.onCopyToMine && (
        <Button variant="outlined" startIcon={<PersonAddOutlinedIcon />} onClick={actions.onCopyToMine}>
          {directory ? t`Add to my contacts` : t`Copy to my contacts`}
        </Button>
      )}
      <Tooltip title={t`More actions`}>
        <IconButton aria-label={t`More actions for ${name}`} aria-haspopup="menu" onClick={(event: MouseEvent<HTMLElement>) => actions.onMenu(event.currentTarget)}>
          <MoreVertIcon />
        </IconButton>
      </Tooltip>
    </Box>
  );

  const birth = card.anniversaries?.birth?.date;
  const note = Object.values(card.notes ?? {})[0]?.note;

  return (
    <Box component="article" aria-label={name} sx={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: "auto", px: { xs: 2, md: 3 }, py: 2 }}>
      {actions.onBack && (
        <IconButton aria-label={t`Back to the list`} onClick={actions.onBack} sx={{ mb: 1 }} edge="start">
          <BackIcon />
        </IconButton>
      )}
      {header}
      {buttons}
      {isGroup(card) ? (
        <GroupMembers store={store} accountId={accountId} group={card} order={order} readOnly={readOnly} cardState={cardState} actions={actions} />
      ) : (
        <Box sx={{ mt: 3 }}>
          {card["rustpost:hasKey"] && (
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2, display: "flex", alignItems: "center", gap: 0.75 }}>
              <InfoOutlinedIcon fontSize="small" aria-hidden />
              {t`This contact has an encryption key.`}
            </Typography>
          )}
          {emailEntries(card).length > 0 && (
            <Section title={t`Email`}>
              {emailEntries(card).map(([key, entry]) => ({ key, entry, address: entry.address })).map(({ key, entry, address }) => (
                <Box key={key} sx={{ display: "flex", alignItems: "center", gap: 1, minHeight: 40 }}>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography component="bdi" dir="ltr" sx={{ display: "block", overflowWrap: "anywhere", fontSize: 15 }}>
                      {entry.address}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {entry.label || labels[contextKey(entry.contexts)]}
                    </Typography>
                  </Box>
                  <Tooltip title={t`New message`}>
                    <IconButton aria-label={t`New message to ${address}`} onClick={() => actions.onMessage([{ name, email: entry.address }])}>
                      <MailOutlineIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Box>
              ))}
            </Section>
          )}
          {sortedEntries(card.phones).length > 0 && (
            <Section title={t`Phone`}>
              {sortedEntries(card.phones).map(([key, entry]) => (
                <Box key={key} sx={{ display: "flex", alignItems: "center", gap: 1, minHeight: 40 }}>
                  <Box sx={{ flex: 1 }}>
                    <Link href={telHref(entry.number)} underline="hover" sx={{ fontSize: 15 }}>
                      <bdi dir="ltr">{entry.number}</bdi>
                    </Link>
                    <Typography variant="caption" color="text.secondary" component="div">
                      {entry.label || labels[phoneTypeOf(entry)]}
                    </Typography>
                  </Box>
                </Box>
              ))}
            </Section>
          )}
          {sortedEntries(card.addresses).length > 0 && (
            <Section title={t`Address`}>
              {sortedEntries(card.addresses).map(([key, entry]) => {
                const lines = addressLines(entry, intl);
                return (
                  <Box key={key} sx={{ display: "flex", alignItems: "flex-start", gap: 1, mb: 1 }}>
                    <Box sx={{ flex: 1 }}>
                      <Typography component="address" dir="auto" sx={{ fontStyle: "normal", whiteSpace: "pre-line", fontSize: 15 }}>
                        {lines.join("\n")}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {entry.label || labels[contextKey(entry.contexts)]}
                      </Typography>
                    </Box>
                    <Tooltip title={copied === key ? t`Copied` : t`Copy`}>
                      <IconButton aria-label={t`Copy the address`} onClick={() => void copy(key, lines.join("\n"))}>
                        <ContentCopyOutlinedIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                );
              })}
            </Section>
          )}
          {birth && birthdayText(birth, intl) && (
            <Section title={t`Birthday`}>
              <Typography>{birthdayText(birth, intl)}</Typography>
            </Section>
          )}
          {Object.keys(card.links ?? {}).length > 0 && (
            <Section title={t`Website`}>
              {Object.entries(card.links ?? {}).map(([key, link]) =>
                /^https?:\/\//i.test(link.uri) ? (
                  <Link key={key} href={link.uri} target="_blank" rel="noopener noreferrer" dir="ltr" sx={{ display: "block", overflowWrap: "anywhere" }}>
                    {link.uri}
                  </Link>
                ) : (
                  <Typography key={key} dir="ltr" sx={{ overflowWrap: "anywhere" }}>
                    {link.uri}
                  </Typography>
                ),
              )}
            </Section>
          )}
          {Object.keys(card.keywords ?? {}).length > 0 && (
            <Section title={t`Labels`}>
              <Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap" }}>
                {Object.keys(card.keywords ?? {}).map((label) => (
                  <Chip key={label} size="small" label={label} />
                ))}
              </Box>
            </Section>
          )}
          {note && (
            <Section title={t`Notes`}>
              <Typography dir="auto" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                <LinkedText text={note} />
              </Typography>
            </Section>
          )}
          {!directory && <CardGroups store={store} accountId={accountId} card={card} onOpenGroup={actions.onOpenGroup} />}
        </Box>
      )}
    </Box>
  );
}

/** The groups this card is in (`hasMember`). */
function CardGroups({ store, accountId, card, onOpenGroup }: { store: PeopleStore; accountId: Id; card: ContactCard; onOpenGroup: (group: ContactCard) => void }) {
  const { t } = useLingui();
  const [groups, setGroups] = useState<ContactCard[] | null>(null);
  const version = usePeopleState(store, (state) => state.version);
  useEffect(() => {
    let cancelled = false;
    store
      .groupsOf(accountId, card)
      .then((list) => !cancelled && setGroups(list))
      .catch(() => !cancelled && setGroups([]));
    return () => {
      cancelled = true;
    };
  }, [store, accountId, card, version]);
  if (!groups || groups.length === 0) return null;
  return (
    <Section title={t`Groups`}>
      <Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap" }}>
        {groups.map((group) => (
          <Chip key={group.id} icon={<GroupsOutlinedIcon />} label={group.name?.full || t`(unnamed group)`} onClick={() => onOpenGroup(group)} />
        ))}
      </Box>
    </Section>
  );
}

/** A group's members: remove, add from the same book, email the group (section 7.1). */
function GroupMembers({ store, accountId, group, order, readOnly, cardState, actions }: { store: PeopleStore; accountId: Id; group: ContactCard; order: NameOrder; readOnly: boolean; cardState?: string; actions: DetailActions }) {
  const { t } = useLingui();
  const [members, setMembers] = useState<Awaited<ReturnType<PeopleStore["membersOf"]>> | null>(null);
  const [input, setInput] = useState("");
  const [options, setOptions] = useState<ContactCard[]>([]);
  const [busy, setBusy] = useState(false);
  const bookId = Object.keys(group.addressBookIds)[0] ?? "";
  const groupName = group.name?.full || t`(unnamed group)`;

  useEffect(() => {
    let cancelled = false;
    store
      .membersOf(accountId, group)
      .then((value) => !cancelled && setMembers(value))
      .catch((error) => {
        if (!cancelled) setMembers({ resolved: [], unresolved: [] });
        actions.onError(error);
      });
    return () => {
      cancelled = true;
    };
  }, [store, accountId, group]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const text = input.trim();
    if (!text) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      store
        .findPeopleIn(accountId, bookId, text)
        .then((list) => !cancelled && setOptions(list.filter((card) => !group.members?.[memberUri(card)])))
        .catch(() => !cancelled && setOptions([]));
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [input, store, accountId, bookId, group.members]);

  const change = async (add: string[], remove: string[], announcement: string) => {
    setBusy(true);
    try {
      await store.updateCard(accountId, group.id, membersPatch(add, remove));
      actions.onAnnounce(announcement);
    } catch (error) {
      actions.onError(error);
    } finally {
      setBusy(false);
    }
  };

  const emailGroup = async () => {
    try {
      const expansion = await store.expand(accountId, group.id);
      actions.onMessage(expansion.members.map((member) => ({ name: member.name, email: member.email })));
    } catch (error) {
      actions.onError(error);
    }
  };

  const count = members ? members.resolved.length : 0;
  return (
    <Box sx={{ mt: 2 }}>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 2 }}>
        <Button variant="contained" startIcon={<MailOutlineIcon />} onClick={() => void emailGroup()} disabled={!members || count === 0} sx={{ boxShadow: "none" }}>
          {t`Email group`}
        </Button>
        <Tooltip title={t`More actions`}>
          <IconButton aria-label={t`More actions for ${groupName}`} aria-haspopup="menu" onClick={(event: MouseEvent<HTMLElement>) => actions.onMenu(event.currentTarget)}>
            <MoreVertIcon />
          </IconButton>
        </Tooltip>
      </Box>
      {!readOnly && (
        <Autocomplete<ContactCard, false, false, false>
          options={input.trim() ? options : []}
          filterOptions={(all) => all}
          inputValue={input}
          value={null}
          onInputChange={(_event, value, reason) => reason !== "reset" && setInput(value)}
          onChange={(_event, card) => {
            if (!card) return;
            setInput("");
            const added = contactName(card, order);
            void change([memberUri(card)], [], t`${added} added to ${groupName}`);
          }}
          getOptionLabel={(card) => contactName(card, order)}
          noOptionsText={t`No contacts in this address book match`}
          disabled={busy}
          renderOption={(props, card) => {
            const { key, ...rest } = props as typeof props & { key: string };
            const optionName = contactName(card, order);
            return (
              <Box component="li" key={key} {...rest} sx={{ display: "flex", gap: 1.5, alignItems: "center" }}>
                <ContactAvatar accountId={accountId} card={card} name={optionName} state={cardState} size={28} />
                <Box sx={{ minWidth: 0 }}>
                  <Typography noWrap sx={{ fontSize: 14, fontWeight: 600 }}>
                    {optionName}
                  </Typography>
                  <Typography noWrap variant="caption" color="text.secondary" component="div" dir="ltr">
                    {preferredEmail(card) ?? ""}
                  </Typography>
                </Box>
              </Box>
            );
          }}
          renderInput={(params) => <TextField {...params} size="small" label={t`Add members`} placeholder={t`Name or address in this address book`} />}
          sx={{ mb: 2, maxWidth: 480 }}
        />
      )}
      <Section title={members ? plural(count, { one: "# member", other: "# members" }) : t`Members`}>
        {!members ? (
          <Skeleton variant="rounded" height={120} />
        ) : (
          <>
            {members.unresolved.length > 0 && (
              <Alert severity="info" variant="outlined" sx={{ mb: 1 }}>
                {plural(members.unresolved.length, { one: "# member could not be found", other: "# members could not be found" })}
              </Alert>
            )}
            {members.resolved.length === 0 && members.unresolved.length === 0 && (
              <Typography color="text.secondary" variant="body2">
                {t`This group has no members yet.`}
              </Typography>
            )}
            <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0 }}>
              {members.resolved.map(({ member, card, email }) => {
                const memberName = card ? contactName(card, order) : (email ?? member);
                const address = card ? preferredEmail(card) : email;
                return (
                  <Box component="li" key={member} sx={{ display: "flex", alignItems: "center", gap: 1.5, minHeight: 48 }}>
                    <ContactAvatar accountId={accountId} card={card} name={memberName} state={cardState} size={32} />
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography noWrap dir="auto" sx={{ fontSize: 14, fontWeight: 600 }}>
                        {memberName}
                      </Typography>
                      {address && (
                        <Typography noWrap variant="caption" color="text.secondary" component="div" dir="ltr">
                          {address}
                        </Typography>
                      )}
                    </Box>
                    {!readOnly && (
                      <Tooltip title={t`Remove from group`}>
                        <span>
                          <IconButton aria-label={t`Remove ${memberName} from ${groupName}`} disabled={busy} onClick={() => void change([], [member], t`${memberName} removed from ${groupName}`)}>
                            <CloseIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                    )}
                  </Box>
                );
              })}
            </Box>
          </>
        )}
      </Section>
    </Box>
  );
}
