import { useLingui } from "@lingui/react/macro";
import BusinessOutlinedIcon from "@mui/icons-material/BusinessOutlined";
import ContactPageOutlinedIcon from "@mui/icons-material/ContactPageOutlined";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import MailOutlineIcon from "@mui/icons-material/MailOutlined";
import PersonAddOutlinedIcon from "@mui/icons-material/PersonAddOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import CircularProgress from "@mui/material/CircularProgress";
import Divider from "@mui/material/Divider";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import MenuItem from "@mui/material/MenuItem";
import MenuList from "@mui/material/MenuList";
import Popover from "@mui/material/Popover";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { EmailAddress } from "@rustpost/jmap-client";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { jmap } from "../api.ts";
import { formatAddress } from "../compose/addresses.ts";
import { useCompose } from "../compose/context.ts";
import { ContactEditor, type PhotoInput } from "../people/ContactEditor.tsx";
import { createContact, hasContacts, lookupAddress, uploadPhoto, type AddressLookup } from "../people/lookup.ts";
import { requestOpenContact } from "../people/navigation.ts";
import { JPEG } from "../people/photo.ts";
import { createCard, draftFromAddress, type ContactDraft } from "../people/requests.ts";
import { PeopleSetError } from "../people/store.ts";
import { useShell } from "../shell/ShellContext.tsx";
import { useToast } from "../shell/toasts.tsx";
import { displayName } from "./format.ts";
import { SenderAvatar } from "./SenderAvatar.tsx";

const LOADING = "loading";
const NONE = "none";
const PEOPLE = "people";

/**
 * A sender or recipient name in the reading pane (contacts.md 7.5): a
 * button that opens a popover with Add to contacts (or Open contact), New
 * message, Copy address and, for directory members, View in directory.
 * Other designs put their badges in `adornment`, next to the chip.
 */
export function AddressChip({ address, adornment, strong = false }: { address: EmailAddress; adornment?: ReactNode; strong?: boolean }) {
  const { t } = useLingui();
  const c = useTheme().m3;
  const compose = useCompose();
  const shell = useShell();
  const toast = useToast();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [lookup, setLookup] = useState<AddressLookup | null | typeof NONE | typeof LOADING>(LOADING);
  const [adding, setAdding] = useState<ContactDraft | null>(null);
  const [bookKey, setBookKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ draft: ContactDraft; error: string | null; busy: boolean } | null>(null);
  const name = displayName(address);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        if (!(await hasContacts(jmap))) {
          if (!cancelled) setLookup(NONE);
          return;
        }
        const found = await lookupAddress(jmap, address.email);
        if (cancelled) return;
        setLookup(found ?? NONE);
        if (found) setBookKey(found.books[0]?.key ?? "");
      } catch {
        if (!cancelled) setLookup(NONE);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, address.email]);

  const close = () => {
    setOpen(false);
    setAdding(null);
    setError(null);
    requestAnimationFrame(() => anchor?.focus());
  };

  const found = lookup !== LOADING && lookup !== NONE ? lookup : null;
  const book = found?.books.find((candidate) => candidate.key === bookKey) ?? found?.books[0];

  const refusal = (failure: unknown) => {
    if (!(failure instanceof PeopleSetError)) return t`The contact could not be saved. Try again.`;
    const reason = failure.setError.type;
    return t`The contact was refused (${reason}).`;
  };

  const save = async (draft: ContactDraft, photo: PhotoInput = { kind: "keep" }, target = book) => {
    if (!target) return;
    const book = target;
    const blobId = photo.kind === "new" ? await uploadPhoto(jmap, book.accountId, photo.blob) : null;
    const card = await createContact(jmap, book.accountId, createCard(draft, book.book.id, blobId ? { kind: "upload", blobId, mediaType: JPEG } : { kind: "keep" }));
    setLookup({ ...found!, contact: { accountId: book.accountId, id: card.id } });
    const bookName = book.book.name;
    toast(t`${name} added to ${bookName}`);
  };

  const quickSave = async (event: FormEvent) => {
    event.preventDefault();
    if (!adding) return;
    setBusy(true);
    setError(null);
    try {
      await save(adding);
      close();
    } catch (failure) {
      setError(refusal(failure));
    } finally {
      setBusy(false);
    }
  };

  const openPeople = (target: { accountId: string; id: string }) => {
    close();
    requestOpenContact(target);
    shell.openModule(PEOPLE);
  };

  const item = ({ key, label, icon, run }: { key: string; label: string; icon: ReactNode; run: () => void }) => (
    <MenuItem key={key} onClick={run}>
      <ListItemIcon>{icon}</ListItemIcon>
      <ListItemText>{label}</ListItemText>
    </MenuItem>
  );

  return (
    <>
      <ButtonBase
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={address.name ? formatAddress(address) : address.email}
        onClick={(event) => {
          setLookup(LOADING);
          setAnchor(event.currentTarget);
          setOpen(true);
        }}
        sx={{ font: "inherit", color: "inherit", fontWeight: strong ? 700 : "inherit", borderRadius: 1, px: 0.25, verticalAlign: "baseline", "&:hover": { textDecoration: "underline" }, "&.Mui-focusVisible": { outline: `2px solid ${c.primary}` } }}
      >
        <bdi>{name}</bdi>
      </ButtonBase>
      {adornment}
      <Popover
        open={open}
        anchorEl={anchor}
        onClose={close}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{ paper: { role: "dialog", "aria-labelledby": titleId, sx: { width: 320, maxWidth: "calc(100vw - 32px)", borderRadius: 3 } } as object }}
      >
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "center", p: 2 }}>
          <SenderAvatar address={address} size={44} />
          <Box sx={{ minWidth: 0 }}>
            <Typography id={titleId} component="h2" noWrap dir="auto" sx={{ fontWeight: 700 }}>
              {name}
            </Typography>
            <Typography variant="body2" color="text.secondary" noWrap dir="ltr" sx={{ textAlign: "start" }}>
              {address.email}
            </Typography>
          </Box>
        </Box>
        <Divider />
        {adding ? (
          <Box component="form" onSubmit={(event) => void quickSave(event)} sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
            {error && <Alert severity="error">{error}</Alert>}
            <Box sx={{ display: "flex", gap: 1 }}>
              <TextField size="small" autoFocus label={t`First name`} value={adding.given} onChange={(event) => setAdding({ ...adding, given: event.target.value, displayName: [event.target.value, adding.surname].filter(Boolean).join(" ") })} />
              <TextField size="small" label={t`Last name`} value={adding.surname} onChange={(event) => setAdding({ ...adding, surname: event.target.value, displayName: [adding.given, event.target.value].filter(Boolean).join(" ") })} />
            </Box>
            <TextField size="small" label={t`Email`} value={adding.emails[0]?.value ?? ""} onChange={(event) => setAdding({ ...adding, emails: [{ value: event.target.value, type: "other" }] })} slotProps={{ htmlInput: { dir: "ltr" } }} />
            {found && found.books.length > 1 && (
              <TextField select size="small" label={t`Address book`} value={book?.key ?? ""} onChange={(event) => setBookKey(event.target.value)}>
                {found.books.map((candidate) => (
                  <MenuItem key={candidate.key} value={candidate.key}>
                    {candidate.book.name}
                  </MenuItem>
                ))}
              </TextField>
            )}
            <Box sx={{ display: "flex", gap: 1, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <Button
                onClick={() => {
                  setEditor({ draft: adding, error: null, busy: false });
                  setOpen(false);
                  setAdding(null);
                }}
              >
                {t`More details`}
              </Button>
              <Button type="submit" variant="contained" disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null} sx={{ boxShadow: "none" }}>
                {t`Save`}
              </Button>
            </Box>
          </Box>
        ) : (
          <MenuList dense autoFocusItem aria-label={t`Actions for ${name}`}>
            {lookup === LOADING && (
              <MenuItem disabled>
                <ListItemIcon>
                  <CircularProgress size={16} />
                </ListItemIcon>
                <ListItemText>{t`Looking in your contacts…`}</ListItemText>
              </MenuItem>
            )}
            {found?.contact && item({ key: "open", label: t`Open contact`, icon: <ContactPageOutlinedIcon fontSize="small" />, run: () => openPeople(found.contact!) })}
            {found && !found.contact && found.books.length > 0 && item({ key: "add", label: t`Add to contacts`, icon: <PersonAddOutlinedIcon fontSize="small" />, run: () => setAdding(draftFromAddress(address.name, address.email)) })}
            {item({ key: "message", label: t`New message`, icon: <MailOutlineIcon fontSize="small" />, run: () => {
              close();
              compose.newMessage([address]);
            } })}
            {item({ key: "copy", label: t`Copy address`, icon: <ContentCopyOutlinedIcon fontSize="small" />, run: () => {
              void navigator.clipboard?.writeText(address.email).then(
                () => toast(t`Address copied`),
                () => toast(t`The address could not be copied.`),
              );
              close();
            } })}
            {found?.directory && item({ key: "directory", label: t`View in directory`, icon: <BusinessOutlinedIcon fontSize="small" />, run: () => openPeople(found.directory!) })}
          </MenuList>
        )}
      </Popover>
      {editor && found && (
        <ContactEditor
          title={t`Add to contacts`}
          initial={editor.draft}
          books={found.books}
          bookKey={book?.key}
          busy={editor.busy}
          error={editor.error}
          onCancel={() => {
            setEditor(null);
            requestAnimationFrame(() => anchor?.focus());
          }}
          onSave={(draft, chosen, photo) => {
            const target = found.books.find((candidate) => candidate.key === chosen) ?? book;
            if (chosen) setBookKey(chosen);
            setEditor({ ...editor, draft, busy: true, error: null });
            save(draft, photo, target)
              .then(() => {
                setEditor(null);
                requestAnimationFrame(() => anchor?.focus());
              })
              .catch((failure) => setEditor((current) => current && { ...current, busy: false, error: refusal(failure) }));
          }}
        />
      )}
    </>
  );
}
