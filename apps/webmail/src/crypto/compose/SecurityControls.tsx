import { useLingui } from "@lingui/react/macro";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import DrawIcon from "@mui/icons-material/Draw";
import GppMaybeIcon from "@mui/icons-material/GppMaybe";
import LockIcon from "@mui/icons-material/Lock";
import LockOpenIcon from "@mui/icons-material/LockOpen";
import VerifiedUserIcon from "@mui/icons-material/VerifiedUser";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import ListSubheader from "@mui/material/ListSubheader";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import ToggleButton from "@mui/material/ToggleButton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { KeyType } from "@rustpost/jmap-client";
import { useId, useState, type ReactNode } from "react";
import { Fingerprint, Ltr } from "../ui/Fingerprint.tsx";
import type { RecipientKey, RecipientStatus } from "../lookup.ts";
import { CRYPTO_KEYS, KIND_NAMES } from "../shortcuts.ts";

const CHECKING: RecipientStatus = "checking";
const TOGGLE_SIGN = "sign";
const TOGGLE_ENCRYPT = "encrypt";

export function useStatusText() {
  const { t } = useLingui();
  return (key: RecipientKey | undefined): string => {
    const source: Record<string, string> = {
      local: t`a user of this server`,
      peer: t`your saved keys`,
      contact: t`your contacts`,
      directory: t`the directory`,
      wkd: t`their domain`,
      vks: t`keys.openpgp.org`,
    };
    switch (key?.status) {
      case "ready":
        return t`encryption key found (${source[key.chosen?.source ?? ""] ?? ""})`;
      case "verified":
        return t`verified encryption key`;
      case "missing":
        return t`no encryption key`;
      case "expired":
        return t`only expired or revoked keys`;
      case "changed":
        return t`the key has changed`;
      default:
        return t`looking up the encryption key`;
    }
  };
}

const ICON: Record<RecipientStatus, typeof LockIcon> = {
  ready: LockIcon,
  verified: VerifiedUserIcon,
  missing: LockOpenIcon,
  expired: GppMaybeIcon,
  changed: GppMaybeIcon,
  checking: LockIcon,
};

/** The chip adornment (section 7.2): an icon, with the text in the chip's accessible name. */
export function ChipStatus({ recipient }: { recipient: RecipientKey | undefined }) {
  const theme = useTheme();
  const text = useStatusText()(recipient);
  const status: RecipientStatus = recipient?.status ?? CHECKING;
  if (status === "checking") return <CircularProgress aria-hidden size={12} thickness={6} sx={{ mx: 0.5 }} data-chip-status="checking" />;
  const Icon = ICON[status];
  const color = status === "ready" || status === "verified" ? theme.palette.success.main : status === "missing" ? theme.palette.warning.main : theme.palette.warning.dark;
  const tail = recipient?.chosen?.fingerprint.slice(-16);
  return (
    <Tooltip title={tail ? `${text} · ${tail.replace(/(.{4})(?=.)/g, "$1 ")}` : text}>
      <Icon aria-hidden data-chip-status={status} sx={{ fontSize: 14, color, mx: 0.25 }} />
    </Tooltip>
  );
}

export interface ToolbarProps {
  sign: boolean;
  encrypt: boolean;
  type: KeyType;
  bothTypes: boolean;
  /** Below the md breakpoint the toggles move into the overflow menu (section 7.9). */
  narrow: boolean;
  onSign: () => void;
  onEncrypt: () => void;
  onType: (type: KeyType) => void;
  onAttachKey?: () => void;
  onDetails: () => void;
}

/** Sign and Encrypt toggles with their small menu (section 7.2). */
export function SecurityToolbar(props: ToolbarProps) {
  const { t } = useLingui();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const close = () => setAnchor(null);
  const menu = (
    <Menu id={menuId} anchorEl={anchor} open={Boolean(anchor)} onClose={close}>
      {props.narrow && <ListSubheader>{t`Security`}</ListSubheader>}
      {props.narrow && (
        <MenuItem onClick={props.onSign} role="menuitemcheckbox" aria-checked={props.sign}>
          <ListItemIcon>
            <DrawIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t`Sign`}</ListItemText>
          <Switch edge="end" size="small" checked={props.sign} tabIndex={-1} slotProps={{ input: { "aria-hidden": true } }} />
        </MenuItem>
      )}
      {props.narrow && (
        <MenuItem onClick={props.onEncrypt} role="menuitemcheckbox" aria-checked={props.encrypt}>
          <ListItemIcon>
            <LockIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t`Encrypt`}</ListItemText>
          <Switch edge="end" size="small" checked={props.encrypt} tabIndex={-1} slotProps={{ input: { "aria-hidden": true } }} />
        </MenuItem>
      )}
      {props.narrow && <Divider />}
      {props.bothTypes && (
        <MenuItem role="menuitemradio" aria-checked={props.type === "openpgp"} selected={props.type === "openpgp"} onClick={() => (props.onType("openpgp"), close())}>
          {t`OpenPGP`}
        </MenuItem>
      )}
      {props.bothTypes && (
        <MenuItem role="menuitemradio" aria-checked={props.type === "smime"} selected={props.type === "smime"} onClick={() => (props.onType("smime"), close())}>
          {t`S/MIME`}
        </MenuItem>
      )}
      {props.onAttachKey && props.type === "openpgp" && <MenuItem onClick={() => (props.onAttachKey!(), close())}>{t`Attach my public key`}</MenuItem>}
      <MenuItem onClick={() => (props.onDetails(), close())}>{t`Security details…`}</MenuItem>
    </Menu>
  );
  if (props.narrow) {
    return (
      <>
        <Tooltip title={t`Security options`}>
          <IconButton aria-label={t`Security options`} aria-haspopup="menu" aria-controls={anchor ? menuId : undefined} onClick={(event) => setAnchor(event.currentTarget)}>
            {props.encrypt ? <LockIcon color="success" /> : props.sign ? <DrawIcon /> : <LockOpenIcon />}
          </IconButton>
        </Tooltip>
        {menu}
      </>
    );
  }
  const toggle = (id: string, pressed: boolean, label: string, icon: ReactNode, onClick: () => void, shortcut: string) => (
    <Tooltip title={`${label} (${shortcut})`}>
      <ToggleButton value={id} data-security-toggle={id} aria-label={label} selected={pressed} aria-pressed={pressed} size="small" onChange={onClick} sx={{ gap: 0.75, px: 1.25, py: 0.5, border: "none", borderRadius: 999, textTransform: "none", fontWeight: 600 }}>
        {icon}
        {label}
      </ToggleButton>
    </Tooltip>
  );
  return (
    <Box role="group" aria-label={t`Security`} sx={{ display: "flex", alignItems: "center", gap: 0.25 }}>
      {toggle(TOGGLE_SIGN, props.sign, t`Sign`, <DrawIcon fontSize="small" />, props.onSign, CRYPTO_KEYS.sign.join("+"))}
      {toggle(TOGGLE_ENCRYPT, props.encrypt, t`Encrypt`, <LockIcon fontSize="small" />, props.onEncrypt, CRYPTO_KEYS.encrypt.join("+"))}
      <Tooltip title={t`Security options`}>
        <IconButton size="small" aria-label={t`Security options`} aria-haspopup="menu" aria-controls={anchor ? menuId : undefined} onClick={(event) => setAnchor(event.currentTarget)}>
          <ArrowDropDownIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      {menu}
    </Box>
  );
}

function SimpleDialog({ open, title, children, actions, onClose }: { open: boolean; title: string; children: ReactNode; actions: ReactNode; onClose: () => void }) {
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} maxWidth="sm" fullWidth>
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <DialogContent>{children}</DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", gap: 1 }}>{actions}</DialogActions>
    </Dialog>
  );
}

/** Some recipients have no key: nothing goes out unencrypted without this explicit choice (section 7.2). */
export function MissingKeysDialog({ addresses, onRemove, onSendPlain, onImport, onClose }: { addresses: string[] | null; onRemove: () => void; onSendPlain: () => void; onImport: () => void; onClose: () => void }) {
  const { t } = useLingui();
  const count = addresses?.length ?? 0;
  const list = (addresses ?? []).join(", ");
  return (
    <SimpleDialog
      open={Boolean(addresses)}
      onClose={onClose}
      title={count === 1 ? t`1 recipient has no encryption key: ${list}` : t`${count} recipients have no encryption key: ${list}`}
      actions={
        <>
          <Button onClick={onClose}>{t`Cancel`}</Button>
          <Button onClick={onImport}>{t`Import a key…`}</Button>
          <Button onClick={onSendPlain}>{t`Send without encryption`}</Button>
          <Button variant="contained" onClick={onRemove} autoFocus>
            {t`Remove them`}
          </Button>
        </>
      }
    >
      <DialogContentText>{t`Without their key, the message can only be sent unencrypted. “Send without encryption” turns Encrypt off and keeps Sign.`}</DialogContentText>
    </SimpleDialog>
  );
}

/** Section 7.5: a looked-up key differs from the pinned one. */
export function KeyChangedDialog({ recipient, onUseNew, onKeepOld, onClose }: { recipient: RecipientKey | null; onUseNew: () => void; onKeepOld: () => void; onClose: () => void }) {
  const { t } = useLingui();
  const [compare, setCompare] = useState(false);
  const address = recipient?.address ?? "";
  return (
    <SimpleDialog
      open={Boolean(recipient)}
      onClose={onClose}
      title={t`${address}'s key has changed since you last wrote to them`}
      actions={
        <>
          <Button onClick={onClose}>{t`Cancel`}</Button>
          <Button onClick={() => setCompare(!compare)} aria-expanded={compare}>
            {t`Compare fingerprints`}
          </Button>
          <Button onClick={onKeepOld}>{t`Keep the old key`}</Button>
          <Button variant="contained" onClick={onUseNew}>
            {t`Use the new key`}
          </Button>
        </>
      }
    >
      <DialogContentText>{t`This can mean that they made a new key, or that someone is trying to read their mail. If you can, ask them for their fingerprint.`}</DialogContentText>
      {compare && recipient && (
        <Box sx={{ mt: 2, display: "grid", gridTemplateColumns: "auto 1fr", gap: 1 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {t`Old key`}
          </Typography>
          <Fingerprint value={recipient.pinned?.fingerprint ?? ""} />
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {t`New key`}
          </Typography>
          <Fingerprint value={recipient.chosen?.fingerprint ?? ""} />
        </Box>
      )}
    </SimpleDialog>
  );
}

/** Sign or Encrypt without an own key of the chosen type (section 7.2). */
export function OwnKeyDialog({ type, onOpenSettings, onClose }: { type: KeyType | null; onOpenSettings: () => void; onClose: () => void }) {
  const { t } = useLingui();
  return (
    <SimpleDialog
      open={Boolean(type)}
      onClose={onClose}
      title={t`Create or import a key to sign and encrypt`}
      actions={
        <>
          <Button onClick={onClose}>{t`Cancel`}</Button>
          <Button variant="contained" onClick={onOpenSettings} autoFocus>
            {t`Open Encryption settings`}
          </Button>
        </>
      }
    >
      <DialogContentText>
        {type === "smime" ? t`You need your own S/MIME certificate to sign and encrypt with S/MIME.` : t`You need your own OpenPGP key to sign and encrypt. Encrypted messages are encrypted to it too, so you can read your sent copy.`}
      </DialogContentText>
    </SimpleDialog>
  );
}

/** Security details of the message being written. */
export function ComposeDetailsDialog({ open, onClose, type, sign, encrypt, recipients }: { open: boolean; onClose: () => void; type: KeyType; sign: boolean; encrypt: boolean; recipients: RecipientKey[] }) {
  const { t } = useLingui();
  const text = useStatusText();
  return (
    <SimpleDialog open={open} onClose={onClose} title={t`Security details`} actions={<Button onClick={onClose}>{t`Close`}</Button>}>
      <Typography variant="body2" sx={{ mb: 1.5 }}>
        {[KIND_NAMES[type], sign ? t`signed` : t`not signed`, encrypt ? t`encrypted` : t`not encrypted`].join(" · ")}
      </Typography>
      {encrypt && (
        <Box component="ul" sx={{ m: 0, p: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 1 }}>
          {recipients.map((recipient) => (
            <Box component="li" key={recipient.address} sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
              <ChipStatus recipient={recipient} />
              <Ltr>{recipient.address}</Ltr>
              <Typography variant="caption" color="text.secondary">
                {text(recipient)}
              </Typography>
              {recipient.chosen && <Fingerprint value={recipient.chosen.fingerprint} tail size={12} />}
            </Box>
          ))}
        </Box>
      )}
    </SimpleDialog>
  );
}
