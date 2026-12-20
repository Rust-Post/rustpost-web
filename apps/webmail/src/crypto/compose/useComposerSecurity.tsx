import { useLingui } from "@lingui/react/macro";
import LockIcon from "@mui/icons-material/Lock";
import Alert from "@mui/material/Alert";
import Tooltip from "@mui/material/Tooltip";
import type { KeyType } from "@rustpost/jmap-client";
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { DraftController } from "../../compose/draft.ts";
import { ConfirmDialog } from "../../mail/Dialogs.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { intlLocale, useLocale } from "../../i18n/i18n.tsx";
import { fileSize } from "../../mail/format.ts";
import { cryptoErrorMessage } from "../errors.ts";
import { requestEncryptionPage } from "../hooks.ts";
import type { RecipientKey } from "../lookup.ts";
import type { CryptoProblem } from "../send.ts";
import { SLOW_BYTES } from "../sendLimits.ts";

const OPENPGP: KeyType = "openpgp";
import { UnlockDialog } from "../ui/Unlock.tsx";
import { chooseKey } from "./protectedHooks.ts";
import { ChipStatus, ComposeDetailsDialog, KeyChangedDialog, MissingKeysDialog, OwnKeyDialog, SecurityToolbar, useStatusText } from "./SecurityControls.tsx";
import { useComposeSecurity } from "./useComposeSecurity.ts";

/**
 * Everything the composer shows for signing and encryption (docs/crypto.md
 * 7.2, 7.5, 7.6, 7.9): the toggles, chip status, the dialogs of a protected
 * send, and the keyboard shortcuts. `repliesToEncrypted` makes Encrypt start
 * on and asks before it is turned off.
 */
export function useComposerSecurity(controller: DraftController, options: { narrow: boolean; repliesToEncrypted: boolean; onRetrySend: () => void }) {
  const { t, i18n } = useLingui();
  const { locale } = useLocale();
  const toast = useToast();
  const security = useComposeSecurity(controller);
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const statusText = useStatusText();
  const [ownKeyFor, setOwnKeyFor] = useState<KeyType | null>(null);
  const [unlockFor, setUnlockFor] = useState<string[] | null>(null);
  const [missing, setMissing] = useState<string[] | null>(null);
  const [changed, setChanged] = useState<RecipientKey[]>([]);
  const [confirmPlain, setConfirmPlain] = useState(false);
  const [details, setDetails] = useState(false);
  const [autoNote, setAutoNote] = useState(false);
  const autoApplied = useRef(false);

  // The user's defaults, once keys and settings are known, unless they already chose.
  useEffect(() => {
    if (!security.available || autoApplied.current) return;
    autoApplied.current = true;
    const settings = security.settings;
    const type: KeyType = security.hasOpenpgp && security.hasSmime ? settings.defaultType : security.hasSmime ? "smime" : "openpgp";
    const has = type === "smime" ? security.hasSmime : security.hasOpenpgp;
    const patch: Parameters<DraftController["setSecurity"]>[0] = { cryptoType: type };
    if (has && settings.signByDefault && !state.sign) patch.sign = true;
    if (has && settings.encryptByDefault && !state.encrypt) patch.encrypt = true;
    if (type !== state.cryptoType || patch.sign || patch.encrypt) controller.setSecurity(patch, true);
  }, [security.available, security.settings, security.hasOpenpgp, security.hasSmime, controller, state.sign, state.encrypt, state.cryptoType]);

  // Autocrypt (Level 1 §2.4): every recipient prefers encryption and so does the user.
  useEffect(() => {
    if (controller.securityChosen || state.encrypt || !security.settings.encryptByDefault || state.cryptoType !== "openpgp") return;
    if (security.recommendation === "encrypt" && security.hasOpenpgp) {
      controller.setSecurity({ encrypt: true }, true);
      // The note follows the change the controller just announced.
      void Promise.resolve().then(() => setAutoNote(true));
    }
  }, [security.recommendation, security.settings.encryptByDefault, security.hasOpenpgp, state.encrypt, state.cryptoType, controller]);

  const hasOwn = (type: KeyType) => (type === "smime" ? security.hasSmime : security.hasOpenpgp);

  const toggleEncrypt = () => {
    if (state.encrypt) {
      if (options.repliesToEncrypted) {
        setConfirmPlain(true);
        return;
      }
      controller.setSecurity({ encrypt: false });
      return;
    }
    if (!hasOwn(state.cryptoType)) {
      setOwnKeyFor(state.cryptoType);
      return;
    }
    controller.setSecurity({ encrypt: true });
  };

  const toggleSign = () => {
    if (!state.sign && !hasOwn(state.cryptoType)) {
      setOwnKeyFor(state.cryptoType);
      return;
    }
    controller.setSecurity({ sign: !state.sign });
  };

  const attachKey = () => {
    const key = security.ownKey("openpgp");
    if (!key) {
      setOwnKeyFor(OPENPGP);
      return;
    }
    const blob = new Blob([key.publicKey], { type: "application/pgp-keys" });
    controller.addFiles([{ blob, name: `${key.fingerprint}.asc`, type: "application/pgp-keys" }]);
  };

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return false;
    const key = event.code === "KeyE" || event.key.toLowerCase() === "e" ? "e" : event.code === "KeyS" || event.key.toLowerCase() === "s" ? "s" : null;
    if (!key) return false;
    event.preventDefault();
    if (key === "e") toggleEncrypt();
    else toggleSign();
    return true;
  };

  const handleProblem = (problem: CryptoProblem) => {
    switch (problem.kind) {
      case "noOwnKey":
        setOwnKeyFor(problem.type);
        break;
      case "locked":
        setUnlockFor(problem.fingerprints);
        break;
      case "missingKeys":
        setMissing(problem.addresses);
        break;
      case "keyChanged":
        setChanged(problem.keys);
        break;
      case "tooLarge": {
        const limit = fileSize(problem.limit, intlLocale(locale));
        toast(t`Signed or encrypted, the message would be larger than ${limit}. Remove some attachments or images.`);
        break;
      }
    }
  };

  const removeMissing = () => {
    const drop = new Set(missing ?? []);
    const keep = (list: typeof state.to) => list.filter((address) => !drop.has(address.email.toLowerCase()));
    controller.update({ to: keep(state.to), cc: keep(state.cc), bcc: keep(state.bcc) });
    setMissing(null);
    if ([...keep(state.to), ...keep(state.cc), ...keep(state.bcc)].length > 0) options.onRetrySend();
  };

  const decideChanged = async (useNew: boolean) => {
    const [first, ...rest] = changed;
    if (!first?.chosen) return;
    if (useNew) {
      chooseKey(controller, first.address, first.chosen);
      // Updating the pin: the new key becomes the one remembered for this address.
      try {
        await security.store.savePeer({ type: state.cryptoType, email: first.address, publicKey: first.chosen.publicKey, chain: first.chosen.chain, source: "lookup" });
        if (first.pinned?.peerKeyId) await security.store.deletePeer(first.pinned.peerKeyId);
      } catch (error) {
        toast(i18n._(cryptoErrorMessage(error)));
      }
    } else if (first.pinned) {
      chooseKey(controller, first.address, first.pinned);
    }
    setChanged(rest);
    if (rest.length === 0) options.onRetrySend();
  };

  const recipients = [...security.recipientKeys.values()];
  const size = state.attachments.reduce((sum, attachment) => sum + attachment.size, 0);
  const watching = security.watching;

  return {
    available: security.available,
    chipStatus: watching ? (address: string) => <ChipStatus recipient={security.recipientKeys.get(address.toLowerCase())} /> : undefined,
    chipLabel: watching ? (address: string) => statusText(security.recipientKeys.get(address.toLowerCase())) : undefined,
    toolbar: security.available ? (
      <SecurityToolbar
        sign={state.sign}
        encrypt={state.encrypt}
        type={state.cryptoType}
        bothTypes={security.hasOpenpgp && security.hasSmime}
        narrow={options.narrow}
        onSign={toggleSign}
        onEncrypt={toggleEncrypt}
        onType={(type) => controller.setSecurity({ cryptoType: type })}
        onAttachKey={attachKey}
        onDetails={() => setDetails(true)}
      />
    ) : null,
    /** The lock in the phone composer's top bar (section 7.9). */
    headerIndicator:
      security.available && options.narrow && state.encrypt ? (
        <Tooltip title={t`This message will be encrypted`}>
          <LockIcon color="success" fontSize="small" aria-label={t`This message will be encrypted`} />
        </Tooltip>
      ) : null,
    notes: (
      <>
        {autoNote && state.encrypt && (
          <Alert severity="info" onClose={() => setAutoNote(false)} sx={{ mx: 2, mb: 1 }}>
            {t`Encryption is on because all recipients prefer encrypted mail.`}
          </Alert>
        )}
        {state.encrypt && size > SLOW_BYTES && (
          <Alert severity="warning" sx={{ mx: 2, mb: 1 }}>
            {t`Large attachments make encrypted sending slow.`}
          </Alert>
        )}
      </>
    ),
    onKeyDown,
    handleProblem,
    dialogs: (
      <>
        <OwnKeyDialog
          type={ownKeyFor}
          onClose={() => setOwnKeyFor(null)}
          onOpenSettings={() => {
            setOwnKeyFor(null);
            requestEncryptionPage(ownKeyFor === "smime" ? "smime" : "openpgp");
          }}
        />
        <UnlockDialog
          open={Boolean(unlockFor)}
          store={security.store}
          fingerprints={unlockFor ?? undefined}
          reason={t`Your key must be unlocked to sign this message.`}
          onClose={() => setUnlockFor(null)}
          onUnlocked={() => {
            setUnlockFor(null);
            options.onRetrySend();
          }}
        />
        <MissingKeysDialog
          addresses={missing}
          onClose={() => setMissing(null)}
          onRemove={removeMissing}
          onSendPlain={() => {
            setMissing(null);
            controller.setSecurity({ encrypt: false });
            options.onRetrySend();
          }}
          onImport={() => {
            setMissing(null);
            requestEncryptionPage("peers");
          }}
        />
        <KeyChangedDialog recipient={changed[0] ?? null} onClose={() => setChanged([])} onUseNew={() => void decideChanged(true)} onKeepOld={() => void decideChanged(false)} />
        <ConfirmDialog
          open={confirmPlain}
          title={t`Send the quoted text without encryption?`}
          confirmLabel={t`Turn encryption off`}
          danger
          onClose={() => setConfirmPlain(false)}
          onConfirm={() => {
            setConfirmPlain(false);
            controller.setSecurity({ encrypt: false });
          }}
        >
          {t`You are replying to an encrypted message. Without encryption, the quoted text travels readable.`}
        </ConfirmDialog>
        <ComposeDetailsDialog open={details} onClose={() => setDetails(false)} type={state.cryptoType} sign={state.sign} encrypt={state.encrypt} recipients={recipients} />
      </>
    ),
  };
}
