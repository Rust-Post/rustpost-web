import { useLingui } from "@lingui/react/macro";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormGroup from "@mui/material/FormGroup";
import FormLabel from "@mui/material/FormLabel";
import IconButton from "@mui/material/IconButton";
import LinearProgress from "@mui/material/LinearProgress";
import MenuItem from "@mui/material/MenuItem";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import type { CryptoKey, Identity } from "@rustpost/jmap-client";
import { useId, useState } from "react";
import { cryptoErrorMessage } from "../errors.ts";
import { fromUtf8 } from "../mime/bytes.ts";
import type { PgpKeyInfo } from "../protocol.ts";
import { CryptoError } from "../protocol.ts";
import type { CryptoStore } from "../store.ts";
import { Fingerprint, Ltr } from "../ui/Fingerprint.tsx";
import { PassphraseField, passphraseStrength } from "../ui/PassphraseField.tsx";
import { FILES } from "../shortcuts.ts";
import { FileButton, FormDialog, Note, readFile, saveFile } from "./common.tsx";

const saveAs = (file: { name: string; type: string }, data: Uint8Array | string) => saveFile(file.name, file.type, data);

export const MIN_PASSPHRASE = 12;
export const LEGACY_COMMAND = "openssl pkcs12 -in old.p12 -legacy -nodes | openssl pkcs12 -export -out new.p12";

function useStrengthText() {
  const { t } = useLingui();
  return (value: string) => [t`Too short: use at least 12 characters`, t`Weak: add words or different characters`, t`Fair`, t`Strong`][passphraseStrength(value)]!;
}

function NewPassphrase({ value, repeat, onChange, onRepeat, label }: { value: string; repeat: string; onChange: (value: string) => void; onRepeat: (value: string) => void; label?: string }) {
  const { t } = useLingui();
  const strength = useStrengthText();
  const level = passphraseStrength(value);
  const mismatch = repeat.length > 0 && repeat !== value;
  return (
    <>
      <PassphraseField label={label ?? t`Passphrase`} value={value} onChange={(event) => onChange(event.target.value)} helperText={value ? strength(value) : t`At least 12 characters. A few unrelated words work well.`} />
      {value && <LinearProgress aria-hidden variant="determinate" value={(level / 3) * 100} color={level >= 2 ? "success" : level === 1 ? "warning" : "error"} sx={{ mt: -1.5, borderRadius: 1 }} />}
      <PassphraseField label={t`Repeat the passphrase`} value={repeat} onChange={(event) => onRepeat(event.target.value)} error={mismatch} helperText={mismatch ? t`The passphrases don't match.` : " "} />
    </>
  );
}

const passphraseOk = (value: string, repeat: string) => value.length >= MIN_PASSPHRASE && value === repeat;

/** Create key (section 7.4): addresses, name, expiry, passphrase twice, server copy, then the backup step. */
export function CreateKeyDialog({ open, store, identities, mayEscrow, onClose, onCreated }: { open: boolean; store: CryptoStore; identities: Identity[]; mayEscrow: boolean; onClose: () => void; onCreated: (key: CryptoKey) => void }) {
  const { t, i18n } = useLingui();
  const primary = identities[0];
  // Identities can arrive after the dialog mounted: until changed, the primary address and name.
  const [chosenEmails, setEmails] = useState<string[] | null>(null);
  const [chosenName, setName] = useState<string | null>(null);
  const emails = chosenEmails ?? (primary ? [primary.email] : []);
  const name = chosenName ?? primary?.name ?? "";
  const [years, setYears] = useState(3);
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [escrow, setEscrow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ key: CryptoKey; revocation: string } | null>(null);
  const [backedUp, setBackedUp] = useState(false);
  const addressesId = useId();

  const reset = () => {
    setPassphrase("");
    setRepeat("");
    setResult(null);
    setBackedUp(false);
    setError(null);
  };
  const close = () => {
    if (result && !result.key.hasSecretKeyOnServer && !backedUp) return;
    reset();
    onClose();
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await store.createOpenpgpKey({ name: name.trim(), emails, expiresIn: years === 0 ? 0 : years * 365 * 86400, passphrase, escrow: escrow && mayEscrow });
      setResult({ key: created.key, revocation: created.revocationCertificate });
      onCreated(created.key);
    } catch (failure) {
      setError(i18n._(cryptoErrorMessage(failure)));
    } finally {
      setBusy(false);
    }
  };

  const downloadSecret = async () => {
    if (!result) return;
    setBusy(true);
    try {
      const armored = await store.exportSecret(result.key, passphrase, passphrase);
      saveAs(FILES.secretKey(result.key.fingerprint), armored);
      setBackedUp(true);
    } catch (failure) {
      setError(i18n._(cryptoErrorMessage(failure)));
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    const mandatory = !result.key.hasSecretKeyOnServer;
    return (
      <FormDialog
        open={open}
        title={mandatory ? t`Download a backup` : t`Your key is ready`}
        onClose={close}
        actions={
          <Button variant="contained" onClick={close} disabled={mandatory && !backedUp}>
            {t`Done`}
          </Button>
        }
      >
        <Note>{mandatory ? t`Your key is only in this browser. Download the backup now and keep it somewhere safe: without it, losing this browser means losing your encrypted mail.` : t`A copy of your key is on the server, protected by your passphrase.`}</Note>
        <Typography variant="body2">
          {t`Fingerprint`}: <Fingerprint value={result.key.fingerprint} />
        </Typography>
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1, alignItems: "flex-start" }}>
          {mandatory && (
            <Button variant="outlined" onClick={() => void downloadSecret()} disabled={busy}>
              {backedUp ? t`Secret key downloaded` : t`Download secret key`}
            </Button>
          )}
          <Button variant="outlined" onClick={() => saveAs(FILES.revocation(result.key.fingerprint), result.revocation)}>
            {t`Download revocation certificate`}
          </Button>
        </Box>
        <Note>{t`The revocation certificate lets you withdraw the key if you lose it or its passphrase.`}</Note>
        {error && <Alert severity="error">{error}</Alert>}
      </FormDialog>
    );
  }

  const valid = emails.length > 0 && passphraseOk(passphrase, repeat);
  return (
    <FormDialog
      open={open}
      title={t`Create an OpenPGP key`}
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{t`Cancel`}</Button>
          <Button variant="contained" onClick={() => void create()} disabled={!valid || busy}>
            {busy ? t`Creating…` : t`Create key`}
          </Button>
        </>
      }
    >
      <FormGroup aria-labelledby={addressesId}>
        <FormLabel id={addressesId}>{t`Addresses to include`}</FormLabel>
        {identities.map((identity) => (
          <FormControlLabel
            key={identity.id}
            control={<Checkbox checked={emails.includes(identity.email)} onChange={(event) => setEmails(event.target.checked ? [...emails, identity.email] : emails.filter((email) => email !== identity.email))} />}
            label={<Ltr>{identity.email}</Ltr>}
          />
        ))}
      </FormGroup>
      <TextField label={t`Name`} value={name} onChange={(event) => setName(event.target.value)} fullWidth />
      <TextField select label={t`Expires`} value={years} onChange={(event) => setYears(Number(event.target.value))} fullWidth>
        <MenuItem value={1}>{t`In 1 year`}</MenuItem>
        <MenuItem value={2}>{t`In 2 years`}</MenuItem>
        <MenuItem value={3}>{t`In 3 years`}</MenuItem>
        <MenuItem value={0}>{t`Never`}</MenuItem>
      </TextField>
      <NewPassphrase value={passphrase} repeat={repeat} onChange={setPassphrase} onRepeat={setRepeat} />
      <Alert severity="warning">{t`You'll need this to read your encrypted mail. We can't recover it.`}</Alert>
      {mayEscrow && (
        <FormControlLabel control={<Checkbox checked={escrow} onChange={(event) => setEscrow(event.target.checked)} />} label={t`Keep a copy on the server so you can use this key on other devices`} />
      )}
      {error && <Alert severity="error">{error}</Alert>}
    </FormDialog>
  );
}

/** Import key (section 7.4): an OpenPGP secret key from a file or pasted text. */
export function ImportKeyDialog({ open, store, ownAddresses, mayEscrow, onClose, onOpenPeers }: { open: boolean; store: CryptoStore; ownAddresses: string[]; mayEscrow: boolean; onClose: () => void; onOpenPeers: () => void }) {
  const { t, i18n } = useLingui();
  const [data, setData] = useState<Uint8Array | string>("");
  const [info, setInfo] = useState<PgpKeyInfo | null>(null);
  const [publicOnly, setPublicOnly] = useState(false);
  const [filePassphrase, setFilePassphrase] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [escrow, setEscrow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inspect = async (value: Uint8Array | string) => {
    setData(value);
    setError(null);
    setInfo(null);
    setPublicOnly(false);
    if (typeof value === "string" && !value.trim()) return;
    try {
      const { keys } = await store.crypto.call("inspectOpenpgp", { data: value });
      const key = keys[0];
      if (!key) throw new CryptoError({ code: "invalidKey", message: "no key" });
      setInfo(key.info);
      setPublicOnly(!key.info.isPrivate);
    } catch (failure) {
      setError(i18n._(cryptoErrorMessage(failure)));
    }
  };

  const close = () => {
    setData("");
    setInfo(null);
    setFilePassphrase("");
    setPassphrase("");
    setRepeat("");
    setError(null);
    onClose();
  };

  const own = info ? info.emails.filter((email) => ownAddresses.includes(email)) : [];
  const foreign = info ? info.emails.filter((email) => !ownAddresses.includes(email)) : [];
  const unprotected = Boolean(info && info.isPrivate && !info.isProtected);
  // The stored copy uses the file's passphrase unless a new one is given; an unprotected key must get one.
  const storePassphrase = unprotected || passphrase ? passphrase : filePassphrase;
  const valid = info && info.isPrivate && own.length > 0 && (unprotected ? passphraseOk(passphrase, repeat) : filePassphrase.length > 0 && (!passphrase || passphraseOk(passphrase, repeat)));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await store.importOpenpgpKey(data, unprotected ? null : filePassphrase, storePassphrase, escrow && mayEscrow);
      close();
    } catch (failure) {
      setError(i18n._(cryptoErrorMessage(failure)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      title={t`Import an OpenPGP key`}
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{t`Cancel`}</Button>
          <Button variant="contained" onClick={() => void save()} disabled={!valid || busy}>
            {busy ? t`Importing…` : t`Import`}
          </Button>
        </>
      }
    >
      <Note>{t`Choose the file of your secret key (.asc, .gpg, .pgp, .key) or paste it.`}</Note>
      <FileButton accept=".asc,.gpg,.pgp,.key,application/pgp-keys" label={t`Choose a file`} onFile={(file) => void readFile(file).then((bytes) => inspect(/-----BEGIN/.test(fromUtf8(bytes.subarray(0, 64))) ? fromUtf8(bytes) : bytes))} />
      <TextField
        label={t`Or paste the key`}
        multiline
        minRows={4}
        maxRows={10}
        value={typeof data === "string" ? data : ""}
        onChange={(event) => void inspect(event.target.value)}
        slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, style: { fontFamily: "monospace", fontSize: 12 } } }}
      />
      {publicOnly && (
        <Alert severity="info" action={<Button onClick={onOpenPeers}>{t`Correspondents' keys`}</Button>}>
          {t`This is a public key. Public keys of other people go under “Correspondents' keys”.`}
        </Alert>
      )}
      {info && info.isPrivate && (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
          <Typography variant="body2">
            {t`Fingerprint`}: <Fingerprint value={info.fingerprint} />
          </Typography>
          {own.map((email) => (
            <Typography key={email} variant="body2">
              <Ltr>{email}</Ltr>
            </Typography>
          ))}
          {foreign.map((email) => (
            <Typography key={email} variant="body2" color="text.secondary">
              <Ltr>{email}</Ltr> · {t`not your address`}
            </Typography>
          ))}
          {own.length === 0 && <Alert severity="error">{t`This key doesn't contain any of your addresses.`}</Alert>}
          {info.version === 6 && <Alert severity="warning">{t`GnuPG and Thunderbird can't read messages signed or encrypted with version 6 keys yet.`}</Alert>}
        </Box>
      )}
      {info?.isPrivate && !unprotected && <PassphraseField label={t`Passphrase of the file`} value={filePassphrase} onChange={(event) => setFilePassphrase(event.target.value)} />}
      {info?.isPrivate && (
        <>
          <Note>{unprotected ? t`This key has no passphrase. Choose one to protect it here.` : t`To keep it under another passphrase, enter a new one (optional).`}</Note>
          <NewPassphrase label={unprotected ? t`Passphrase` : t`New passphrase`} value={passphrase} repeat={repeat} onChange={setPassphrase} onRepeat={setRepeat} />
          {mayEscrow && <FormControlLabel control={<Checkbox checked={escrow} onChange={(event) => setEscrow(event.target.checked)} />} label={t`Keep a copy on the server so you can use this key on other devices`} />}
        </>
      )}
      {error && <Alert severity="error">{error}</Alert>}
    </FormDialog>
  );
}

/** Import certificate (.p12, .pfx), with the legacy conversion hint (section 7.4). */
export function ImportCertificateDialog({ open, store, mayEscrow, onClose }: { open: boolean; store: CryptoStore; mayEscrow: boolean; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const [file, setFile] = useState<{ name: string; data: Uint8Array } | null>(null);
  const [filePassphrase, setFilePassphrase] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [escrow, setEscrow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [copied, setCopied] = useState(false);

  const close = () => {
    setFile(null);
    setFilePassphrase("");
    setPassphrase("");
    setRepeat("");
    setError(null);
    setLegacy(false);
    onClose();
  };
  const storePassphrase = passphrase || filePassphrase;
  const valid = file && filePassphrase && (passphrase ? passphraseOk(passphrase, repeat) : filePassphrase.length >= MIN_PASSPHRASE);

  const save = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setLegacy(false);
    try {
      await store.importPkcs12(file.data, filePassphrase, storePassphrase, escrow && mayEscrow);
      close();
    } catch (failure) {
      if (failure instanceof CryptoError && failure.code === "legacyEncryption") setLegacy(true);
      else setError(i18n._(cryptoErrorMessage(failure)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      title={t`Import an S/MIME certificate`}
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{t`Cancel`}</Button>
          <Button variant="contained" onClick={() => void save()} disabled={!valid || busy}>
            {busy ? t`Importing…` : t`Import`}
          </Button>
        </>
      }
    >
      <Note>{t`Choose the PKCS #12 file (.p12, .pfx) your certificate authority gave you.`}</Note>
      <FileButton accept=".p12,.pfx,application/x-pkcs12" label={t`Choose a file`} onFile={(chosen) => void readFile(chosen).then((data) => setFile({ name: chosen.name, data }))} />
      {file && (
        <Typography variant="body2" dir="auto">
          {file.name}
        </Typography>
      )}
      <PassphraseField label={t`Passphrase of the file`} value={filePassphrase} onChange={(event) => setFilePassphrase(event.target.value)} />
      <Note>{t`It is stored under the same passphrase unless you choose another one here (at least 12 characters).`}</Note>
      <NewPassphrase label={t`New passphrase`} value={passphrase} repeat={repeat} onChange={setPassphrase} onRepeat={setRepeat} />
      {mayEscrow && (
        <>
          <FormControlLabel control={<Checkbox checked={escrow} onChange={(event) => setEscrow(event.target.checked)} />} label={t`Keep a copy on the server so you can use this certificate on other devices`} />
          {escrow && <Note>{t`S/MIME copies on the server resist passphrase guessing less well than OpenPGP keys; choose a long passphrase.`}</Note>}
        </>
      )}
      {legacy && (
        <Alert severity="warning">
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
            <span>{t`This file uses old encryption that this webmail can't open. Convert it with:`}</span>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, p: 1, borderRadius: 1, backgroundColor: "action.hover" }}>
              <Box component="code" sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                <Ltr mono>{LEGACY_COMMAND}</Ltr>
              </Box>
              <Tooltip title={copied ? t`Copied` : t`Copy the command`}>
                <IconButton
                  size="small"
                  aria-label={t`Copy the command`}
                  onClick={() => void navigator.clipboard?.writeText(LEGACY_COMMAND).then(() => setCopied(true), () => {})}
                >
                  <ContentCopyIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Box>
          </Box>
        </Alert>
      )}
      {error && <Alert severity="error">{error}</Alert>}
    </FormDialog>
  );
}

/** Export secret key: the current passphrase and one for the file, with a warning (section 7.4). */
export function ExportSecretDialog({ keyToExport, store, onClose }: { keyToExport: CryptoKey | null; store: CryptoStore; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const [current, setCurrent] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setCurrent("");
    setPassphrase("");
    setRepeat("");
    setError(null);
    onClose();
  };
  const smime = keyToExport?.type === "smime";
  const save = async () => {
    if (!keyToExport) return;
    setBusy(true);
    setError(null);
    try {
      const data = await store.exportSecret(keyToExport, current, passphrase);
      saveAs(typeof data === "string" ? FILES.secretKey(keyToExport.fingerprint) : FILES.pkcs12(keyToExport.fingerprint), data);
      close();
    } catch (failure) {
      setError(i18n._(cryptoErrorMessage(failure)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormDialog
      open={Boolean(keyToExport)}
      title={smime ? t`Export the certificate with its private key` : t`Export the secret key`}
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{t`Cancel`}</Button>
          <Button variant="contained" onClick={() => void save()} disabled={!current || !passphraseOk(passphrase, repeat) || busy}>
            {t`Export`}
          </Button>
        </>
      }
    >
      <Alert severity="warning">{t`Anyone with this file and its passphrase can read your encrypted mail and sign as you. Keep it safe.`}</Alert>
      <PassphraseField label={t`Current passphrase`} value={current} onChange={(event) => setCurrent(event.target.value)} />
      <NewPassphrase label={t`Passphrase for the file`} value={passphrase} repeat={repeat} onChange={setPassphrase} onRepeat={setRepeat} />
      {!smime && <Note>{t`The file uses the protection GnuPG and Thunderbird import.`}</Note>}
      {error && <Alert severity="error">{error}</Alert>}
    </FormDialog>
  );
}

export type RevokeReason = "compromised" | "superseded" | "retired";

/** Revoke: asks why, then uploads the revoked key and offers a new one (section 7.4). */
export function RevokeDialog({ keyToRevoke, onClose, onRevoke }: { keyToRevoke: CryptoKey | null; onClose: () => void; onRevoke: (reason: RevokeReason) => Promise<void> }) {
  const { t } = useLingui();
  const [reason, setReason] = useState<RevokeReason>("superseded");
  const [busy, setBusy] = useState(false);
  const labelId = useId();
  return (
    <FormDialog
      open={Boolean(keyToRevoke)}
      title={t`Revoke this key?`}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t`Cancel`}</Button>
          <Button
            variant="contained"
            color="error"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onRevoke(reason).finally(() => setBusy(false));
            }}
          >
            {t`Revoke`}
          </Button>
        </>
      }
    >
      <Note>{t`Correspondents who look the key up learn that it must not be used any more. This can't be undone.`}</Note>
      <FormLabel id={labelId}>{t`Why?`}</FormLabel>
      <RadioGroup aria-labelledby={labelId} value={reason} onChange={(event) => setReason(event.target.value as RevokeReason)}>
        <FormControlLabel value="compromised" control={<Radio />} label={t`The key was compromised`} />
        <FormControlLabel value="superseded" control={<Radio />} label={t`I replaced it with a new key`} />
        <FormControlLabel value="retired" control={<Radio />} label={t`I no longer use it`} />
      </RadioGroup>
    </FormDialog>
  );
}
