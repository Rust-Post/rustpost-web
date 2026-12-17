import { useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import AddAPhotoOutlinedIcon from "@mui/icons-material/AddAPhotoOutlined";
import CloseIcon from "@mui/icons-material/Close";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import Alert from "@mui/material/Alert";
import Autocomplete from "@mui/material/Autocomplete";
import Avatar from "@mui/material/Avatar";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import Slider from "@mui/material/Slider";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { ContactCard, Id } from "@rustpost/jmap-client";
import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { intlLocale, useLocale } from "../i18n/i18n.tsx";
import { usePhoto } from "./ContactAvatar.tsx";
import { monthNames } from "./format.ts";
import { initialsOf } from "./names.ts";
import { centredCrop, checkSource, clampCrop, PhotoError, renderPhoto, browserPhotoEnvironment, type Crop, type Picture } from "./photo.ts";
import { addLabels, canSave, draftProblems, suggestedDisplayName, withNamePart, type AddressRow, type ContactDraft, type EmailRow, type EmailType, type LinkRow, type PhoneRow, type PhoneType } from "./requests.ts";
import type { BookRef } from "./store.ts";

export type PhotoInput = { kind: "keep" } | { kind: "remove" } | { kind: "new"; blob: Blob };

const FRAME = 220;

/** The square crop of a chosen picture: drag (or arrow keys) to position, slider to zoom. */
function PhotoCropper({ file, onDone, onCancel }: { file: File; onDone: (blob: Blob) => void; onCancel: () => void }) {
  const { t } = useLingui();
  const [picture, setPicture] = useState<(Picture & CanvasImageSource) | null>(null);
  const [url] = useState(() => URL.createObjectURL(file));
  const [crop, setCrop] = useState<Crop | null>(null);
  const [error, setError] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; crop: Crop } | null>(null);
  const titleId = useId();

  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  useEffect(() => {
    let cancelled = false;
    browserPhotoEnvironment
      .decode(file)
      .then((decoded) => {
        if (cancelled) return;
        setPicture(decoded as Picture & CanvasImageSource);
        setCrop(centredCrop(decoded));
      })
      .catch(() => !cancelled && setError(t`This picture could not be read.`));
    return () => {
      cancelled = true;
    };
  }, [file, t]);

  const scale = crop ? FRAME / crop.size : 1;
  const nudge = (dx: number, dy: number) => picture && crop && setCrop(clampCrop({ ...crop, x: crop.x + dx, y: crop.y + dy }, picture));
  const onKeyDown = (event: KeyboardEvent) => {
    const step = crop ? Math.max(1, Math.round(crop.size / 20)) : 1;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      nudge(...move);
    }
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!crop) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, crop };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || !picture) return;
    setCrop(clampCrop({ ...start.crop, x: start.crop.x - (event.clientX - start.x) / scale, y: start.crop.y - (event.clientY - start.y) / scale }, picture));
  };
  const use = async () => {
    if (!picture || !crop) return;
    try {
      onDone(await renderPhoto(picture, crop));
    } catch (failure) {
      setError(failure instanceof PhotoError && failure.reason === "tooLarge" ? t`This picture stays too large even when made smaller.` : t`This picture could not be read.`);
    }
  };
  const minSide = picture ? Math.min(picture.width, picture.height) : 1;

  return (
    <Dialog open onClose={onCancel} aria-labelledby={titleId} maxWidth="xs" fullWidth>
      <Typography id={titleId} component="h2" variant="h6" sx={{ px: 3, pt: 2 }}>
        {t`Position the photo`}
      </Typography>
      <DialogContent sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
        {error && <Alert severity="error">{error}</Alert>}
        <Box
          role="img"
          aria-label={t`Photo preview. Drag or use the arrow keys to move it.`}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          sx={{ width: FRAME, height: FRAME, borderRadius: 999, overflow: "hidden", position: "relative", cursor: "grab", touchAction: "none", backgroundColor: "action.hover", "&:focus-visible": { outline: "3px solid", outlineColor: "primary.main" } }}
        >
          {picture && crop && (
            <Box
              component="img"
              src={url}
              alt=""
              draggable={false}
              sx={{ position: "absolute", maxWidth: "none", left: -crop.x * scale, top: -crop.y * scale, width: picture.width * scale, height: picture.height * scale, userSelect: "none", pointerEvents: "none" }}
            />
          )}
        </Box>
        {picture && crop && (
          <Slider
            aria-label={t`Zoom`}
            min={Math.max(16, Math.round(minSide / 4))}
            max={minSide}
            value={minSide - crop.size + Math.max(16, Math.round(minSide / 4))}
            onChange={(_event, value) => {
              const size = minSide - (value as number) + Math.max(16, Math.round(minSide / 4));
              const centre = { x: crop.x + crop.size / 2, y: crop.y + crop.size / 2 };
              setCrop(clampCrop({ x: centre.x - size / 2, y: centre.y - size / 2, size }, picture));
            }}
            sx={{ width: FRAME }}
          />
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onCancel}>{t`Cancel`}</Button>
        <Button variant="contained" disabled={!picture || !crop} onClick={() => void use()}>
          {t`Use photo`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** One repeated list (emails, phones, addresses, websites): a fieldset with add and remove. */
function Rows<T>({ legend, rows, onChange, blank, addLabel, removeLabel, render }: { legend: string; rows: T[]; onChange: (rows: T[]) => void; blank: () => T; addLabel: string; removeLabel: (position: number) => string; render: (row: T, update: (patch: Partial<T>) => void, index: number) => ReactNode }) {
  return (
    <Box component="fieldset" sx={{ border: 0, m: 0, p: 0, minWidth: 0 }}>
      <Typography component="legend" variant="subtitle2" color="text.secondary" sx={{ mb: 1 }}>
        {legend}
      </Typography>
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
        {rows.map((row, index) => (
          <Box key={index} sx={{ display: "flex", gap: 1, alignItems: "flex-start" }}>
            <Box sx={{ flex: 1, minWidth: 0, display: "flex", gap: 1, flexWrap: "wrap" }}>{render(row, (patch) => onChange(rows.map((current, at) => (at === index ? { ...current, ...patch } : current))), index)}</Box>
            <IconButton aria-label={removeLabel(index + 1)} onClick={() => onChange(rows.filter((_, at) => at !== index))} sx={{ mt: 0.5 }}>
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          </Box>
        ))}
      </Box>
      <Button size="small" startIcon={<AddIcon />} onClick={() => onChange([...rows, blank()])} sx={{ mt: 0.5 }}>
        {addLabel}
      </Button>
    </Box>
  );
}

/**
 * The contact editor (contacts.md 7.2): a dialog on desktop and a full-screen
 * sheet on phones. Save sends one ContactCard/set from the parent.
 */
export function ContactEditor({
  title,
  initial,
  books,
  bookKey: initialBook,
  photo,
  labelSuggestions = [],
  hiddenData = false,
  busy,
  error,
  onSave,
  onCancel,
}: {
  title: string;
  initial: ContactDraft;
  /** Writable books to create in; null when editing. */
  books: BookRef[] | null;
  bookKey?: string;
  /** The current photo of an existing card. */
  photo?: { accountId: Id; card: Pick<ContactCard, "media">; state?: string } | null;
  labelSuggestions?: string[];
  hiddenData?: boolean;
  busy: boolean;
  error: string | null;
  onSave: (draft: ContactDraft, bookKey: string | null, photo: PhotoInput) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const titleId = useId();
  const [draft, setDraft] = useState(initial);
  const [moreNames, setMoreNames] = useState(Boolean(initial.prefix || initial.middle || initial.suffix));
  const [bookKey, setBookKey] = useState(initialBook ?? books?.[0]?.key ?? "");
  const [photoInput, setPhotoInput] = useState<PhotoInput>({ kind: "keep" });
  const [chosen, setChosen] = useState<File | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  /** What is typed in Labels and not a label yet. */
  const [labelText, setLabelText] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const existing = usePhoto(photo?.accountId ?? null, photo?.card, photo?.state);
  const problems = draftProblems(draft);
  const set = (patch: Partial<ContactDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const setName = (patch: Parameters<typeof withNamePart>[1]) => setDraft((current) => withNamePart(current, patch));

  const preview = useMemo(() => (photoInput.kind === "new" ? URL.createObjectURL(photoInput.blob) : null), [photoInput]);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);
  const shownPhoto = photoInput.kind === "new" ? preview : photoInput.kind === "remove" ? null : existing;

  const emailTypes: [EmailType, string][] = [["work", t`Work`], ["home", t`Home`], ["other", t`Other`]];
  const phoneTypes: [PhoneType, string][] = [["mobile", t`Mobile`], ["work", t`Work`], ["home", t`Home`], ["other", t`Other`], ["fax", t`Fax`], ["pager", t`Pager`]];
  const months = monthNames(intlLocale(locale));

  /**
   * Makes what is typed in Labels a label when the field is left: Android's
   * Next key does only that. Saving leaves it first (Save is clicked, or Enter
   * pressed in another field; in this one Enter makes the label).
   */
  const commitLabels = () => {
    if (!labelText.trim()) return;
    setDraft((current) => ({ ...current, labels: addLabels(current.labels, labelText) }));
    setLabelText("");
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    setTried(true);
    if (!canSave(problems)) return;
    onSave(draft, books ? bookKey : null, photoInput);
  };

  const choose = (file: File | undefined) => {
    setPhotoError(null);
    if (!file) return;
    try {
      checkSource(file);
      setChosen(file);
    } catch (failure) {
      setPhotoError(failure instanceof PhotoError && failure.reason === "tooLarge" ? t`Choose a picture under 20 MB.` : t`Choose a picture file.`);
    }
  };

  const typeSelect = <V extends string>(label: string, value: V, options: [V, string][], onChange: (value: V) => void) => (
    <TextField select size="small" label={label} value={value} onChange={(event) => onChange(event.target.value as V)} sx={{ width: 130 }}>
      {options.map(([key, text]) => (
        <MenuItem key={key} value={key}>
          {text}
        </MenuItem>
      ))}
    </TextField>
  );

  const saveButton = (
    <Button type="submit" variant="contained" disabled={busy} sx={{ boxShadow: "none" }}>
      {t`Save`}
    </Button>
  );

  const name = draft.displayName || suggestedDisplayName(draft);

  return (
    <Dialog open onClose={(_event, reason) => reason !== "backdropClick" && onCancel()} aria-labelledby={titleId} fullScreen={narrow} maxWidth="md" fullWidth>
      <Box component="form" noValidate onSubmit={submit} sx={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: narrow ? 1 : 3, pt: narrow ? 1 : 2, pb: 1 }}>
          {narrow && (
            <IconButton aria-label={t`Close`} onClick={onCancel}>
              <CloseIcon />
            </IconButton>
          )}
          <Typography id={titleId} component="h2" variant="h2" sx={{ fontSize: 22, flex: 1 }}>
            {title}
          </Typography>
          {narrow && saveButton}
        </Box>
        <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2.5, pt: 1 }}>
          {error && <Alert severity="error">{error}</Alert>}
          {tried && problems.empty && <Alert severity="error">{t`Add a name, an organization or an email address.`}</Alert>}
          {hiddenData && (
            <Alert severity="info" variant="outlined" icon={<InfoOutlinedIcon />}>
              {t`This contact has more details from another app; they are kept.`}
            </Alert>
          )}
          <Box sx={{ display: "flex", gap: 2, alignItems: "center", flexWrap: "wrap" }}>
            <Avatar src={shownPhoto ?? undefined} alt="" aria-hidden sx={{ width: 72, height: 72, fontSize: 26, fontWeight: 700 }}>
              {initialsOf(name) || <AddAPhotoOutlinedIcon />}
            </Avatar>
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              <Button variant="outlined" size="small" startIcon={<AddAPhotoOutlinedIcon />} onClick={() => fileInput.current?.click()}>
                {shownPhoto ? t`Change photo` : t`Add photo`}
              </Button>
              {shownPhoto && (
                <Button size="small" color="error" onClick={() => setPhotoInput({ kind: "remove" })}>
                  {t`Remove photo`}
                </Button>
              )}
              <input
                ref={fileInput}
                type="file"
                accept="image/*"
                hidden
                aria-label={t`Choose a photo`}
                onChange={(event) => {
                  choose(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </Box>
            {photoError && (
              <Typography role="alert" color="error" variant="body2">
                {photoError}
              </Typography>
            )}
          </Box>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
            {moreNames && <TextField size="small" label={t`Prefix`} value={draft.prefix} onChange={(event) => setName({ prefix: event.target.value })} />}
            <TextField size="small" label={t`First name`} value={draft.given} onChange={(event) => setName({ given: event.target.value })} autoFocus slotProps={{ htmlInput: { dir: "auto" } }} />
            {moreNames && <TextField size="small" label={t`Middle name`} value={draft.middle} onChange={(event) => setName({ middle: event.target.value })} />}
            <TextField size="small" label={t`Last name`} value={draft.surname} onChange={(event) => setName({ surname: event.target.value })} slotProps={{ htmlInput: { dir: "auto" } }} />
            {moreNames && <TextField size="small" label={t`Suffix`} value={draft.suffix} onChange={(event) => setName({ suffix: event.target.value })} />}
            <TextField
              size="small"
              label={t`Display name`}
              value={draft.displayName}
              onChange={(event) => set({ displayName: event.target.value, displayNameEdited: event.target.value !== "" })}
              helperText={draft.displayNameEdited ? " " : t`Filled in from the name.`}
              sx={{ gridColumn: { sm: "1 / -1" } }}
              slotProps={{ htmlInput: { dir: "auto" } }}
            />
          </Box>
          {!moreNames && (
            <Button size="small" onClick={() => setMoreNames(true)} sx={{ alignSelf: "flex-start", mt: -1.5 }}>
              {t`More name fields`}
            </Button>
          )}
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr 1fr" }, gap: 1.5 }}>
            <TextField size="small" label={t`Organization`} value={draft.organization} onChange={(event) => set({ organization: event.target.value })} />
            <TextField size="small" label={t`Department`} value={draft.department} onChange={(event) => set({ department: event.target.value })} />
            <TextField size="small" label={t`Job title`} value={draft.title} onChange={(event) => set({ title: event.target.value })} />
          </Box>
          <Rows<EmailRow>
            legend={t`Email`}
            rows={draft.emails}
            onChange={(emails) => set({ emails })}
            blank={() => ({ value: "", type: "work" })}
            addLabel={t`Add email`}
            removeLabel={(position) => t`Remove email ${position}`}
            render={(row, update, index) => {
              const position = index + 1;
              const invalid = problems.invalidEmails.includes(index);
              return (
                <>
                  <TextField size="small" type="email" label={t`Email ${position}`} value={row.value} onChange={(event) => update({ value: event.target.value })} error={invalid} helperText={invalid ? t`This does not look like an email address; it is kept as typed.` : undefined} sx={{ flex: "1 1 220px" }} slotProps={{ htmlInput: { dir: "ltr", spellCheck: false } }} />
                  {typeSelect(t`Type of email ${position}`, row.type, emailTypes, (type) => update({ type }))}
                </>
              );
            }}
          />
          <Rows<PhoneRow>
            legend={t`Phone`}
            rows={draft.phones}
            onChange={(phones) => set({ phones })}
            blank={() => ({ value: "", type: "mobile" })}
            addLabel={t`Add phone`}
            removeLabel={(position) => t`Remove phone ${position}`}
            render={(row, update, index) => {
              const position = index + 1;
              return (
                <>
                  <TextField size="small" type="tel" label={t`Phone ${position}`} value={row.value} onChange={(event) => update({ value: event.target.value })} sx={{ flex: "1 1 220px" }} slotProps={{ htmlInput: { dir: "ltr", inputMode: "tel" } }} />
                  {typeSelect(t`Type of phone ${position}`, row.type, phoneTypes, (type) => update({ type }))}
                </>
              );
            }}
          />
          <Rows<AddressRow>
            legend={t`Address`}
            rows={draft.addresses}
            onChange={(addresses) => set({ addresses })}
            blank={() => ({ type: "home", street: "", locality: "", region: "", postcode: "", country: "" })}
            addLabel={t`Add address`}
            removeLabel={(position) => t`Remove address ${position}`}
            render={(row, update, index) => {
              const position = index + 1;
              return (
                <>
                  <TextField size="small" label={t`Street (address ${position})`} value={row.street} onChange={(event) => update({ street: event.target.value })} sx={{ flex: "1 1 100%" }} />
                  <TextField size="small" label={t`Postal code`} value={row.postcode} onChange={(event) => update({ postcode: event.target.value })} sx={{ flex: "1 1 110px" }} />
                  <TextField size="small" label={t`City`} value={row.locality} onChange={(event) => update({ locality: event.target.value })} sx={{ flex: "2 1 160px" }} />
                  <TextField size="small" label={t`Region`} value={row.region} onChange={(event) => update({ region: event.target.value })} sx={{ flex: "1 1 140px" }} />
                  <TextField size="small" label={t`Country`} value={row.country} onChange={(event) => update({ country: event.target.value })} sx={{ flex: "1 1 140px" }} />
                  {typeSelect(t`Type of address ${position}`, row.type, emailTypes, (type) => update({ type }))}
                </>
              );
            }}
          />
          <Rows<LinkRow>
            legend={t`Website`}
            rows={draft.links}
            onChange={(links) => set({ links })}
            blank={() => ({ value: "" })}
            addLabel={t`Add website`}
            removeLabel={(position) => t`Remove website ${position}`}
            render={(row, update, index) => {
              const position = index + 1;
              const invalid = problems.invalidLinks.includes(index);
              return <TextField size="small" type="url" label={t`Website ${position}`} value={row.value} onChange={(event) => update({ value: event.target.value })} error={invalid} helperText={invalid ? t`Only http and https addresses can be saved.` : undefined} sx={{ flex: 1 }} slotProps={{ htmlInput: { dir: "ltr", spellCheck: false } }} />;
            }}
          />
          <Box component="fieldset" sx={{ border: 0, m: 0, p: 0 }}>
            <Typography component="legend" variant="subtitle2" color="text.secondary" sx={{ mb: 1 }}>
              {t`Birthday`}
            </Typography>
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              <TextField select size="small" label={t`Day`} value={draft.birthday.day} onChange={(event) => set({ birthday: { ...draft.birthday, day: event.target.value } })} sx={{ width: 100 }}>
                <MenuItem value="">{t`None`}</MenuItem>
                {Array.from({ length: 31 }, (_, index) => (
                  <MenuItem key={index} value={String(index + 1)}>
                    {new Intl.NumberFormat(intlLocale(locale)).format(index + 1)}
                  </MenuItem>
                ))}
              </TextField>
              <TextField select size="small" label={t`Month`} value={draft.birthday.month} onChange={(event) => set({ birthday: { ...draft.birthday, month: event.target.value } })} sx={{ width: 160 }}>
                <MenuItem value="">{t`None`}</MenuItem>
                {months.map((month, index) => (
                  <MenuItem key={month} value={String(index + 1)}>
                    {month}
                  </MenuItem>
                ))}
              </TextField>
              <TextField size="small" label={t`Year (optional)`} value={draft.birthday.year} onChange={(event) => set({ birthday: { ...draft.birthday, year: event.target.value.replace(/\D/g, "").slice(0, 4) } })} sx={{ width: 140 }} slotProps={{ htmlInput: { inputMode: "numeric", dir: "ltr" } }} />
            </Box>
            {tried && problems.invalidBirthday && (
              <Typography role="alert" color="error" variant="body2" sx={{ mt: 0.5 }}>
                {t`Choose a day and a month, or clear the birthday.`}
              </Typography>
            )}
          </Box>
          <Autocomplete<string, true, false, true>
            multiple
            freeSolo
            options={labelSuggestions.filter((label) => !draft.labels.includes(label))}
            value={draft.labels}
            // Only a new label is split at commas: one that holds a comma (from another client) stays whole.
            onChange={(_event, labels) => set({ labels: labels.reduce((kept, label) => (draft.labels.includes(label) ? [...new Set([...kept, label])] : addLabels(kept, label)), [] as string[]) })}
            inputValue={labelText}
            onInputChange={(_event, text) => {
              // A comma or a semicolon ends a label, as Enter does: typed or pasted.
              const parts = text.split(/[,;]/);
              if (parts.length === 1) return setLabelText(text);
              set({ labels: addLabels(draft.labels, parts.slice(0, -1)) });
              setLabelText(parts.at(-1)!.trimStart());
            }}
            renderValue={(values, getItemProps) =>
              values.map((label, index) => {
                const { key, ...rest } = getItemProps({ index });
                return <Chip key={key} {...rest} size="small" label={label} />;
              })
            }
            renderInput={(params) => (
              <TextField
                {...params}
                size="small"
                label={t`Labels`}
                helperText={t`Press Enter or type a comma after each label.`}
                slotProps={{
                  ...params.slotProps,
                  htmlInput: {
                    ...params.slotProps.htmlInput,
                    // An Enter key on phone keyboards, instead of Next, which would leave the field.
                    enterKeyHint: "enter",
                    onBlur: (event: FocusEvent<HTMLInputElement>) => {
                      params.slotProps.htmlInput.onBlur?.(event);
                      commitLabels();
                    },
                  },
                }}
              />
            )}
          />
          <TextField label={t`Notes`} value={draft.notes} onChange={(event) => set({ notes: event.target.value })} multiline minRows={3} slotProps={{ htmlInput: { dir: "auto", maxLength: 32768 } }} />
          {books && books.length > 0 && (
            <TextField select size="small" label={t`Address book`} value={bookKey} onChange={(event) => setBookKey(event.target.value)} sx={{ maxWidth: 360 }}>
              {books.map((book) => (
                <MenuItem key={book.key} value={book.key}>
                  {book.kind === "shared" ? `${book.book.name} (${book.ownerName})` : book.book.name}
                </MenuItem>
              ))}
            </TextField>
          )}
        </DialogContent>
        {!narrow && (
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={onCancel}>{t`Cancel`}</Button>
            {saveButton}
          </DialogActions>
        )}
      </Box>
      {chosen && (
        <PhotoCropper
          file={chosen}
          onCancel={() => setChosen(null)}
          onDone={(blob) => {
            setChosen(null);
            setPhotoInput({ kind: "new", blob });
          }}
        />
      )}
    </Dialog>
  );
}
