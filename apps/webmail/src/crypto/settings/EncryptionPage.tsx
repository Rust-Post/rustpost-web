import { useLingui } from "@lingui/react/macro";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import KeyIcon from "@mui/icons-material/Key";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import VerifiedUserIcon from "@mui/icons-material/VerifiedUser";
import Accordion from "@mui/material/Accordion";
import AccordionDetails from "@mui/material/AccordionDetails";
import AccordionSummary from "@mui/material/AccordionSummary";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Skeleton from "@mui/material/Skeleton";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import SearchIcon from "@mui/icons-material/Search";
import type { CryptoKey, CryptoSettings, Identity, PeerKey } from "@rustpost/jmap-client";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { ConfirmDialog } from "../../mail/Dialogs.tsx";
import type { SettingsPageProps } from "../../settings/pages.ts";
import { useToast } from "../../shell/toasts.tsx";
import { cryptoErrorMessage } from "../errors.ts";
import { useCryptoLoad, useCryptoStore } from "../hooks.ts";
import { fromBase64 } from "../mime/bytes.ts";
import { useCryptoState, useUnlockStatus, type CryptoStore } from "../store.ts";
import { CHIP_COLORS, FILES, KIND_NAMES } from "../shortcuts.ts";
import { Fingerprint, Ltr } from "../ui/Fingerprint.tsx";
import { UnlockDialog, useUnlockChoices } from "../ui/Unlock.tsx";
import { Badges, keyState, Note, primaryUserId, saveFile, useDates } from "./common.tsx";
import { CreateKeyDialog, ExportSecretDialog, ImportCertificateDialog, ImportKeyDialog, RevokeDialog, type RevokeReason } from "./KeyDialogs.tsx";
import { ImportPeerDialog, VerifyPeerDialog } from "./PeerDialogs.tsx";

/** Saves a public key (.asc) or certificate (.cer). */
function savePublic(key: { type: "openpgp" | "smime"; fingerprint: string; publicKey: string }) {
  const file = key.type === "openpgp" ? FILES.publicKey(key.fingerprint) : FILES.certificate(key.fingerprint);
  saveFile(file.name, file.type, key.type === "openpgp" ? key.publicKey : fromBase64(key.publicKey));
}

export type EncryptionSection = "openpgp" | "smime" | "preferences" | "peers" | "browser";

const PEERS: EncryptionSection = "peers";

function Section({ id, title, description, children, narrow, expanded, onToggle, actions }: { id: EncryptionSection; title: string; description?: ReactNode; children: ReactNode; narrow: boolean; expanded: boolean; onToggle: () => void; actions?: ReactNode }) {
  const headingId = useId();
  if (narrow) {
    // On phones each section is a list item that opens in place (section 7.9).
    return (
      <Accordion expanded={expanded} onChange={onToggle} disableGutters elevation={0} sx={{ borderBottom: 1, borderColor: "divider", "&::before": { display: "none" } }} data-section={id}>
        <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls={`${headingId}-content`} id={headingId}>
          <Typography component="h3" sx={{ fontWeight: 700 }}>
            {title}
          </Typography>
        </AccordionSummary>
        <AccordionDetails id={`${headingId}-content`} sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          {description && <Note>{description}</Note>}
          {children}
          {actions && <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>{actions}</Box>}
        </AccordionDetails>
      </Accordion>
    );
  }
  return (
    <Box component="section" aria-labelledby={headingId} data-section={id} sx={{ mb: 4 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1, flexWrap: "wrap" }}>
        <Typography id={headingId} variant="subtitle1" component="h3" sx={{ fontWeight: 700, flex: 1 }}>
          {title}
        </Typography>
        {actions}
      </Box>
      {description && (
        <Box sx={{ mb: 1.5 }}>
          <Note>{description}</Note>
        </Box>
      )}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>{children}</Box>
    </Box>
  );
}

function StatusChip({ state }: { state: ReturnType<typeof keyState> }) {
  const { t } = useLingui();
  const labels = { active: t`Active`, soon: t`Expires soon`, expired: t`Expired`, revoked: t`Revoked` };
  return <Chip size="small" label={labels[state]} color={CHIP_COLORS[state]} variant={state === "active" ? "outlined" : "filled"} />;
}

function KeyRow({ keyItem, inBrowser, menu, details }: { keyItem: CryptoKey; inBrowser: boolean; menu: ReactNode; details: ReactNode }) {
  const { t } = useLingui();
  const c = useTheme().m3;
  return (
    <Box component="li" data-key={keyItem.fingerprint} sx={{ listStyle: "none", display: "flex", gap: 1.5, alignItems: "flex-start", p: 1.5, borderRadius: 3, border: `1px solid ${c.outlineVariant}`, backgroundColor: c.surfaceContainerLow }}>
      <Box aria-hidden sx={{ width: 36, height: 36, borderRadius: 2, display: "grid", placeItems: "center", backgroundColor: c.secondaryContainer, color: c.onSecondaryContainer, flexShrink: 0 }}>
        <KeyIcon fontSize="small" />
      </Box>
      <Box sx={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 0.5 }}>
        <Typography sx={{ fontWeight: 700, overflowWrap: "anywhere" }} dir="auto">
          {primaryUserId(keyItem)}
        </Typography>
        <Typography variant="body2" color="text.secondary" component="div">
          <Fingerprint value={keyItem.fingerprint} tail />
        </Typography>
        {details}
        <Badges>
          <StatusChip state={keyState(keyItem)} />
          {keyItem.isDefault && <Chip size="small" label={t`Default`} color="primary" />}
          {keyItem.publish && <Chip size="small" variant="outlined" label={t`Published`} />}
          {keyItem.hasSecretKeyOnServer && <Chip size="small" variant="outlined" label={t`Copy on server`} />}
        </Badges>
        {!inBrowser && !keyItem.hasSecretKeyOnServer && (
          <Typography variant="body2" sx={{ color: c.error }}>
            {t`Not on this browser — import your backup`}
          </Typography>
        )}
      </Box>
      {menu}
    </Box>
  );
}

function RowMenu({ label, items }: { label: string; items: { label: string; onClick: () => void; danger?: boolean; hidden?: boolean }[] }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  return (
    <>
      <IconButton aria-label={label} aria-haspopup="menu" aria-controls={anchor ? menuId : undefined} onClick={(event) => setAnchor(event.currentTarget)}>
        <MoreVertIcon />
      </IconButton>
      <Menu id={menuId} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {items
          .filter((item) => !item.hidden)
          .map((item) => (
            <MenuItem
              key={item.label}
              onClick={() => {
                setAnchor(null);
                item.onClick();
              }}
              sx={item.danger ? { color: "error.main" } : undefined}
            >
              {item.label}
            </MenuItem>
          ))}
      </Menu>
    </>
  );
}

function SettingSwitch({ checked, label, description, onChange, disabled }: { checked: boolean; label: string; description?: string; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <Box>
      <FormControlLabel control={<Switch checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />} label={label} />
      {description && (
        <Typography variant="body2" color="text.secondary" sx={{ paddingInlineStart: 6.5, mt: -0.5 }}>
          {description}
        </Typography>
      )}
    </Box>
  );
}

/**
 * The Encryption settings page (docs/crypto.md 7.4): own OpenPGP keys, own
 * S/MIME certificates, preferences, correspondents' keys and this browser.
 * Registered as one page of the settings area (settings/pages.ts).
 */
export function EncryptionPage({ params }: SettingsPageProps) {
  const initialSection = typeof params?.section === "string" ? (params.section as EncryptionSection) : undefined;
  const { t, i18n } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const toast = useToast();
  const store = useCryptoStore();
  useCryptoLoad(store);
  const state = useCryptoState(store, (value) => value);
  const unlock = useUnlockStatus(store);
  const dates = useDates();
  const choices = useUnlockChoices();
  const [identities, setIdentities] = useState<Identity[]>([]);
  const [open, setOpen] = useState<EncryptionSection | null>(initialSection ?? "openpgp");
  const [dialog, setDialog] = useState<"create" | "import" | "importCert" | "importPeer" | "removeBrowser" | null>(null);
  const [exporting, setExporting] = useState<CryptoKey | null>(null);
  const [revoking, setRevoking] = useState<CryptoKey | null>(null);
  const [deleting, setDeleting] = useState<{ key: CryptoKey; second: boolean } | null>(null);
  const [unlockThen, setUnlockThen] = useState<{ key: CryptoKey; run: () => Promise<void> } | null>(null);
  const [verifying, setVerifying] = useState<PeerKey | null>(null);
  const [deletingPeer, setDeletingPeer] = useState<PeerKey | null>(null);
  const [search, setSearch] = useState("");
  const [offerNew, setOfferNew] = useState(false);

  useEffect(() => {
    void store.client.call("Identity/get", { accountId: store.accountId, ids: null }).then((response) => setIdentities(response.list), () => {});
    void store.loadPeers().catch(() => {});
  }, [store]);

  const capability = state.capability;
  const ownAddresses = identities.map((identity) => identity.email.toLowerCase());
  const openpgpKeys = state.keys.filter((key) => key.type === "openpgp");
  const smimeKeys = state.keys.filter((key) => key.type === "smime");
  const run = async (action: () => Promise<unknown>, done?: string) => {
    try {
      await action();
      if (done) toast(done);
    } catch (error) {
      toast(i18n._(cryptoErrorMessage(error)));
    }
  };
  const withUnlocked = (key: CryptoKey, action: () => Promise<void>) => {
    if (store.isUnlocked(key.fingerprint)) void action();
    else setUnlockThen({ key, run: action });
  };
  const toggle = (section: EncryptionSection) => setOpen(open === section ? null : section);
  const setting = <K extends keyof CryptoSettings>(name: K, value: CryptoSettings[K]) => void run(() => store.updateSettings({ [name]: value } as Partial<CryptoSettings>));

  const peers = useMemo(() => {
    const query = search.trim().toLowerCase();
    return state.peers.filter((peer) => !query || peer.email.includes(query) || peer.userIds.some((id) => id.toLowerCase().includes(query)) || peer.fingerprint.toLowerCase().includes(query));
  }, [state.peers, search]);

  if (state.status === "idle" || state.status === "loading") {
    return (
      <Box role="status" aria-label={t`Loading encryption settings`}>
        <Skeleton variant="rounded" height={88} sx={{ mb: 2 }} />
        <Skeleton variant="rounded" height={88} />
      </Box>
    );
  }
  if (state.status === "unavailable" || !capability) {
    return <Alert severity="info">{t`This server doesn't offer encryption for your account.`}</Alert>;
  }

  const keyMenu = (key: CryptoKey) => {
    const inBrowser = state.browserKeys.includes(key.fingerprint.toUpperCase());
    const items = [
      { label: t`Set as default`, onClick: () => void run(() => store.setDefault(key), t`Default key changed`), hidden: key.isDefault || key.status !== "active" },
      { label: key.publish ? (key.type === "smime" ? t`Remove from the directory` : t`Unpublish`) : key.type === "smime" ? t`Publish in the directory` : t`Publish`, onClick: () => void run(() => store.setPublish(key, !key.publish)) },
      {
        label: key.hasSecretKeyOnServer ? t`Remove server copy` : t`Keep a copy on the server`,
        onClick: () => void run(() => store.setEscrow(key, !key.hasSecretKeyOnServer), key.hasSecretKeyOnServer ? t`Server copy removed` : t`Copy kept on the server`),
        hidden: !capability.mayEscrow || (!key.hasSecretKeyOnServer && !inBrowser),
      },
      ...(key.type === "openpgp"
        ? [1, 2, 3].map((years) => ({
            label: years === 1 ? t`Extend expiry by 1 year` : t`Extend expiry by ${years} years`,
            onClick: () => withUnlocked(key, () => run(() => store.extend(key, years), t`Expiry extended`)),
            hidden: key.status === "revoked",
          }))
        : []),
      {
        label: t`Export public key`,
        onClick: () => savePublic(key),
      },
      { label: key.type === "smime" ? t`Export (PKCS #12)` : t`Export secret key`, onClick: () => setExporting(key), hidden: !inBrowser && !key.hasSecretKeyOnServer },
      { label: t`Revoke`, onClick: () => setRevoking(key), hidden: key.type !== "openpgp" || key.status === "revoked" },
      { label: t`Delete`, onClick: () => setDeleting({ key, second: false }), danger: true },
    ];
    return <RowMenu label={t`Actions for ${primaryUserId(key)}`} items={items} />;
  };

  const keyDetails = (key: CryptoKey) => {
    const soon = keyState(key) === "soon" && key.expiresAt;
    return (
      <>
        <Typography variant="body2" component="div" sx={{ display: "flex", flexWrap: "wrap", columnGap: 1 }}>
          {key.addresses.map((address) => (
            <Ltr key={address}>{address}</Ltr>
          ))}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {t`Created ${dates.day(key.createdAt)}`} · {key.expiresAt ? (soon ? t`Expires ${dates.relative(key.expiresAt)}` : t`Expires ${dates.day(key.expiresAt)}`) : t`Does not expire`}
        </Typography>
      </>
    );
  };

  const certDetails = (key: CryptoKey) => (
    <>
      <Typography variant="body2" component="div">
        {key.addresses.map((address) => (
          <Ltr key={address}>{address}</Ltr>
        ))}
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {t`Valid until ${dates.day(key.expiresAt)}`}
      </Typography>
    </>
  );

  const sourceLabels: Record<string, string> = { import: t`Imported`, autocrypt: t`Autocrypt`, smime: t`From a signed message`, lookup: t`Looked up` };
  const statusLabels: Record<string, string> = { active: t`Active`, expired: t`Expired`, revoked: t`Revoked` };

  return (
    <Box sx={{ maxWidth: 880 }}>
      <Section
        id="openpgp"
        title={t`My OpenPGP keys`}
        narrow={narrow}
        expanded={open === "openpgp"}
        onToggle={() => toggle("openpgp")}
        actions={
          <>
            <Button variant="contained" onClick={() => setDialog("create")}>
              {t`Create key`}
            </Button>
            <Button variant="outlined" onClick={() => setDialog("import")}>
              {t`Import key`}
            </Button>
          </>
        }
      >
        {openpgpKeys.length === 0 ? (
          <Note>{t`You have no OpenPGP key yet. Create one to sign and encrypt, or import the one you use elsewhere.`}</Note>
        ) : (
          <Box component="ul" aria-label={t`My OpenPGP keys`} sx={{ m: 0, p: 0, display: "flex", flexDirection: "column", gap: 1 }}>
            {openpgpKeys.map((key) => (
              <KeyRow key={key.id} keyItem={key} inBrowser={state.browserKeys.includes(key.fingerprint.toUpperCase())} menu={keyMenu(key)} details={keyDetails(key)} />
            ))}
          </Box>
        )}
        {offerNew && (
          <Alert severity="info" onClose={() => setOfferNew(false)} action={<Button onClick={() => (setOfferNew(false), setDialog("create"))}>{t`Create key`}</Button>}>
            {t`The key is revoked. Create a new one to keep signing and encrypting.`}
          </Alert>
        )}
      </Section>

      <Section
        id="smime"
        title={t`My S/MIME certificates`}
        narrow={narrow}
        expanded={open === "smime"}
        onToggle={() => toggle("smime")}
        actions={
          <Button variant="outlined" onClick={() => setDialog("importCert")}>
            {t`Import certificate (.p12, .pfx)`}
          </Button>
        }
      >
        {smimeKeys.length === 0 ? (
          <Note>{t`S/MIME certificates come from a certificate authority, usually as a .p12 or .pfx file.`}</Note>
        ) : (
          <Box component="ul" aria-label={t`My S/MIME certificates`} sx={{ m: 0, p: 0, display: "flex", flexDirection: "column", gap: 1 }}>
            {smimeKeys.map((key) => (
              <KeyRow key={key.id} keyItem={key} inBrowser={state.browserKeys.includes(key.fingerprint.toUpperCase())} menu={keyMenu(key)} details={certDetails(key)} />
            ))}
          </Box>
        )}
      </Section>

      <Section id="preferences" title={t`Preferences`} narrow={narrow} expanded={open === "preferences"} onToggle={() => toggle("preferences")}>
        <TextField select label={t`Default for new messages`} value={state.settings.defaultType} onChange={(event) => setting("defaultType", event.target.value as CryptoSettings["defaultType"])} sx={{ maxWidth: 320 }}>
          <MenuItem value="openpgp">{t`OpenPGP`}</MenuItem>
          <MenuItem value="smime">{t`S/MIME`}</MenuItem>
        </TextField>
        <SettingSwitch checked={state.settings.signByDefault} label={t`Sign messages by default`} onChange={(value) => setting("signByDefault", value)} />
        <SettingSwitch checked={state.settings.encryptByDefault} label={t`Encrypt when possible`} description={t`Also tells others' mail programs that you prefer encrypted mail (Autocrypt).`} onChange={(value) => setting("encryptByDefault", value)} />
        <SettingSwitch checked={state.settings.autocryptSend} label={t`Send my public key with messages`} description={t`Autocrypt (Level 1, without gossip)`} onChange={(value) => setting("autocryptSend", value)} />
        <SettingSwitch checked={state.settings.autocryptCollect} label={t`Collect keys from incoming messages`} onChange={(value) => setting("autocryptCollect", value)} />
        {capability.mayLookupExternal && (
          <SettingSwitch
            checked={state.settings.lookupWkd}
            label={t`Look up recipients' keys on their domain (WKD)`}
            description={t`The recipient's domain learns that someone at this server writes to that address; your IP address is not revealed.`}
            onChange={(value) => setting("lookupWkd", value)}
          />
        )}
        {capability.mayUseKeyserver && (
          <SettingSwitch
            checked={state.settings.lookupKeyserver}
            label={t`Look up keys on keys.openpgp.org`}
            description={t`keys.openpgp.org learns which addresses you write to. The request comes from this server, not from your browser.`}
            onChange={(value) => setting("lookupKeyserver", value)}
          />
        )}
        <TextField select label={t`Keep keys unlocked for`} value={state.settings.unlockMinutes} onChange={(event) => setting("unlockMinutes", Number(event.target.value) as CryptoSettings["unlockMinutes"])} sx={{ maxWidth: 320 }}>
          {choices.map((choice) => (
            <MenuItem key={choice.value} value={choice.value}>
              {choice.label}
            </MenuItem>
          ))}
        </TextField>
        <SettingSwitch checked={state.settings.smimeHideSubject} label={t`Hide the subject of encrypted S/MIME messages`} description={t`Outlook and Apple Mail then show only “[...]” as the subject.`} onChange={(value) => setting("smimeHideSubject", value)} />
      </Section>

      <Section
        id="peers"
        title={t`Correspondents' keys`}
        narrow={narrow}
        expanded={open === "peers"}
        onToggle={() => toggle("peers")}
        actions={
          <Button variant="outlined" onClick={() => setDialog("importPeer")}>
            {t`Import public key`}
          </Button>
        }
      >
        <TextField
          size="small"
          placeholder={t`Search by address, name or fingerprint`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          slotProps={{ htmlInput: { "aria-label": t`Search correspondents' keys` }, input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }}
          sx={{ maxWidth: 420 }}
        />
        {state.peersStatus === "loading" && <Skeleton variant="rounded" height={56} />}
        {state.peersStatus === "ready" && peers.length === 0 && <Note>{search ? t`No key matches.` : t`Keys of people you write to appear here when you import them, receive them or encrypt to them.`}</Note>}
        <Box component="ul" aria-label={t`Correspondents' keys`} sx={{ m: 0, p: 0, display: "flex", flexDirection: "column" }}>
          {peers.map((peer) => (
            <Box component="li" key={peer.id} sx={{ listStyle: "none", display: "flex", alignItems: "center", gap: 1.5, py: 1, borderBottom: 1, borderColor: "divider" }}>
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography variant="body2" sx={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 0.75 }}>
                  <Ltr>{peer.email}</Ltr>
                  {peer.verified && <VerifiedUserIcon fontSize="inherit" color="success" aria-label={t`Verified`} />}
                </Typography>
                <Typography variant="caption" color="text.secondary" component="div">
                  {KIND_NAMES[peer.type]} · {sourceLabels[peer.source] ?? peer.source} · <Fingerprint value={peer.fingerprint} tail size={12} /> · {statusLabels[peer.status] ?? peer.status}
                </Typography>
              </Box>
              <RowMenu
                label={t`Actions for ${peer.email}`}
                items={[
                  { label: t`Mark as verified`, onClick: () => setVerifying(peer), hidden: peer.verified },
                  { label: t`Download`, onClick: () => savePublic(peer) },
                  { label: t`Delete`, onClick: () => setDeletingPeer(peer), danger: true },
                ]}
              />
            </Box>
          ))}
        </Box>
      </Section>

      <Section id="browser" title={t`This browser`} narrow={narrow} expanded={open === "browser"} onToggle={() => toggle("browser")}>
        <Typography variant="body2">{t`Keys stored in this browser: ${state.browserKeys.length}`}</Typography>
        <Typography variant="body2" color="text.secondary">
          {unlock.unlocked.length > 0 ? t`Unlocked now: ${unlock.unlocked.length}` : t`All keys are locked.`}
        </Typography>
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
          <Button variant="outlined" onClick={() => void run(() => store.lock(), t`Keys locked`)} disabled={unlock.unlocked.length === 0}>
            {t`Lock now`}
          </Button>
          <Button variant="outlined" color="error" onClick={() => setDialog("removeBrowser")} disabled={state.browserKeys.length === 0}>
            {t`Remove keys from this browser`}
          </Button>
        </Box>
        <Note>{t`Webmail encryption protects your mail from everyone but the operator of this server, who serves the code that does the encryption. If that is not enough for you, use a desktop mail program or the Mailvelope browser extension.`}</Note>
      </Section>

      <CreateKeyDialog open={dialog === "create"} store={store} identities={identities} mayEscrow={capability.mayEscrow} onClose={() => setDialog(null)} onCreated={() => toast(t`Key created`)} />
      <ImportKeyDialog open={dialog === "import"} store={store} ownAddresses={ownAddresses} mayEscrow={capability.mayEscrow} onClose={() => setDialog(null)} onOpenPeers={() => (setDialog("importPeer"), setOpen(PEERS))} />
      <ImportCertificateDialog open={dialog === "importCert"} store={store} mayEscrow={capability.mayEscrow} onClose={() => setDialog(null)} />
      <ImportPeerDialog open={dialog === "importPeer"} store={store} onClose={() => setDialog(null)} />
      <VerifyPeerDialog peer={verifying} onClose={() => setVerifying(null)} onVerify={(peer) => void run(() => store.verifyPeer(peer.id), t`Key marked as verified`).then(() => setVerifying(null))} />
      <ExportSecretDialog keyToExport={exporting} store={store} onClose={() => setExporting(null)} />
      <RevokeDialog
        keyToRevoke={revoking}
        onClose={() => setRevoking(null)}
        onRevoke={async (reason: RevokeReason) => {
          const key = revoking!;
          setRevoking(null);
          withUnlocked(key, () =>
            run(async () => {
              await store.revoke(key, reason);
              setOfferNew(true);
            }, t`Key revoked`),
          );
        }}
      />
      <ConfirmDialog
        open={Boolean(deleting)}
        title={deleting?.second ? t`This is the only copy of the key` : t`Delete this key?`}
        confirmLabel={deleting?.second ? t`Delete it anyway` : t`Delete`}
        danger
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          const target = deleting!;
          // Double confirmation when no other copy exists (section 7.4).
          if (!target.second && !store.hasOtherCopy(target.key)) {
            setDeleting({ key: target.key, second: true });
            return;
          }
          setDeleting(null);
          void run(() => store.deleteKey(target.key), t`Key deleted`);
        }}
      >
        {deleting?.second ? t`There is no copy on the server. Without a backup, mail encrypted to this key can never be read again.` : t`It is removed from the server and from this browser.`}
      </ConfirmDialog>
      <ConfirmDialog open={Boolean(deletingPeer)} title={t`Delete this key?`} confirmLabel={t`Delete`} danger onClose={() => setDeletingPeer(null)} onConfirm={() => {
        const peer = deletingPeer!;
        setDeletingPeer(null);
        void run(() => store.deletePeer(peer.id), t`Key deleted`);
      }}>
        {deletingPeer?.email ?? ""}
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "removeBrowser"} title={t`Remove keys from this browser?`} confirmLabel={t`Remove`} danger onClose={() => setDialog(null)} onConfirm={() => {
        setDialog(null);
        void run(() => store.removeBrowserKeys(), t`Keys removed from this browser`);
      }}>
        {t`Keys with a copy on the server stay usable after unlocking; the others need your backup.`}
      </ConfirmDialog>
      <UnlockDialog
        open={Boolean(unlockThen)}
        store={store}
        fingerprints={unlockThen ? [unlockThen.key.fingerprint.toUpperCase()] : undefined}
        reason={t`Unlock the key to change it.`}
        onClose={() => setUnlockThen(null)}
        onUnlocked={() => {
          const next = unlockThen;
          setUnlockThen(null);
          if (next) void next.run();
        }}
      />
    </Box>
  );
}

export default EncryptionPage;

export type { CryptoStore };
