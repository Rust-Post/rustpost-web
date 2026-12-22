import { Trans, useLingui } from "@lingui/react/macro";
import AddIcon from "@mui/icons-material/Add";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useState } from "react";
import type { Brand, FeedAction, UrlFeed, UrlList } from "../../api/engine.ts";
import { Surface } from "../../components/Surface.tsx";
import { parseList, sameJson } from "./document.ts";
import { useEngine } from "./EngineContext.tsx";
import { EngineSection } from "./EngineSection.tsx";
import { EngineListField, EngineNumberField, EngineSwitch, FieldGrid, NOT_WHOLE, numeric, useFieldError, useNumberText } from "./fields.tsx";
import { engineFieldMessage } from "./text.ts";

/** One brand: its name and the domains that are really its own. */
function BrandRow({
  brand,
  index,
  onChange,
  onRemove,
  busy,
}: {
  brand: Brand;
  index: number;
  onChange: (brand: Brand) => void;
  onRemove: () => void;
  busy: boolean;
}) {
  const { t, i18n } = useLingui();
  const { state } = useEngine();
  const [domains, setDomains] = useState(brand.domains.join(", "));
  const [shown, setShown] = useState(brand.domains);
  if (!sameJson(shown, brand.domains)) {
    setShown(brand.domains);
    if (!sameJson(parseList(domains), brand.domains)) setDomains(brand.domains.join(", "));
  }
  const nameError = state.fieldErrors[`phishing.brands[${index}].name`];
  const domainsError = Object.entries(state.fieldErrors).find(([field]) => field.startsWith(`phishing.brands[${index}].domains`))?.[1];
  return (
    <Box component="li" sx={{ display: "flex", gap: 1.5, alignItems: "flex-start", flexWrap: "wrap", py: 1 }}>
      <TextField
        size="small"
        label={t`Brand`}
        value={brand.name}
        onChange={(event) => onChange({ ...brand, name: event.target.value })}
        error={Boolean(nameError)}
        helperText={nameError ? i18n._(engineFieldMessage(nameError)) : undefined}
        disabled={busy}
        sx={{ flex: "1 1 160px" }}
      />
      <TextField
        size="small"
        label={t`Its domains`}
        value={domains}
        onChange={(event) => {
          setDomains(event.target.value);
          onChange({ ...brand, domains: parseList(event.target.value) });
        }}
        error={Boolean(domainsError)}
        helperText={domainsError ? i18n._(engineFieldMessage(domainsError)) : undefined}
        disabled={busy}
        sx={{ flex: "3 1 260px" }}
        slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
      />
      <IconButton aria-label={t`Remove the brand ${brand.name}`} onClick={onRemove} disabled={busy}>
        <DeleteOutlineIcon />
      </IconButton>
    </Box>
  );
}

function Brands() {
  const { t } = useLingui();
  const { controller, state, draft } = useEngine();
  const brands = draft?.phishing?.brands ?? [];
  const error = useFieldError("phishing.brands");
  const busy = state.busy === "save";
  const set = (next: Brand[]) => controller.set("phishing.brands", next);
  return (
    <>
      <Box component="ul" aria-label={t`Brands`} sx={{ listStyle: "none", m: 0, p: 0 }}>
        {brands.map((brand, index) => (
          <BrandRow
            // Rows have no id; the index is their identity while editing.
            key={index}
            brand={brand}
            index={index}
            busy={busy}
            onChange={(changed) => set(brands.map((other, at) => (at === index ? changed : other)))}
            onRemove={() => set(brands.filter((_, at) => at !== index))}
          />
        ))}
      </Box>
      {error && state.fieldErrors["phishing.brands"] && (
        <Typography color="error" variant="body2">
          <Trans>There are too many brands (at most 500).</Trans>
        </Typography>
      )}
      <Button startIcon={<AddIcon />} onClick={() => set([...brands, { name: "", domains: [] }])} disabled={busy} sx={{ mt: 1 }}>
        <Trans>Add a brand</Trans>
      </Button>
    </>
  );
}

function UrlLists() {
  const { t, i18n } = useLingui();
  const { controller, state, draft } = useEngine();
  const lists = draft?.urls?.dnsbl ?? [];
  const busy = state.busy === "save";
  const set = (next: UrlList[]) => controller.set("urls.dnsbl", next);
  return (
    <>
      <Box component="ul" aria-label={t`Link blocklists`} sx={{ listStyle: "none", m: 0, p: 0 }}>
        {lists.map((list, index) => {
          const zoneError = state.fieldErrors[`urls.dnsbl[${index}].zone`];
          const zone = list.zone || t`new list`;
          return (
            <Box component="li" key={index} sx={{ display: "flex", gap: 1.5, alignItems: "center", flexWrap: "wrap", py: 1 }}>
              <TextField
                size="small"
                label={t`DNS zone`}
                value={list.zone}
                onChange={(event) => set(lists.map((other, at) => (at === index ? { ...other, zone: event.target.value.trim() } : other)))}
                error={Boolean(zoneError)}
                helperText={zoneError ? i18n._(engineFieldMessage(zoneError)) : undefined}
                disabled={busy}
                sx={{ flex: "2 1 220px" }}
                slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
              />
              <Box sx={{ display: "flex", alignItems: "center" }}>
                <Switch
                  checked={list.enabled}
                  disabled={busy}
                  onChange={(_event, checked) => set(lists.map((other, at) => (at === index ? { ...other, enabled: checked } : other)))}
                  slotProps={{ input: { "aria-label": t`Use ${zone}` } }}
                />
                <Typography variant="body2">
                  <Trans>On</Trans>
                </Typography>
              </Box>
              <Box sx={{ display: "flex", alignItems: "center" }}>
                <Switch
                  checked={list.ips}
                  disabled={busy}
                  onChange={(_event, checked) => set(lists.map((other, at) => (at === index ? { ...other, ips: checked } : other)))}
                  slotProps={{ input: { "aria-label": t`Also ask ${zone} about IP addresses in links` } }}
                />
                <Typography variant="body2">
                  <Trans>Also IP addresses</Trans>
                </Typography>
              </Box>
              <IconButton aria-label={t`Remove ${zone}`} onClick={() => set(lists.filter((_, at) => at !== index))} disabled={busy}>
                <DeleteOutlineIcon />
              </IconButton>
            </Box>
          );
        })}
      </Box>
      <Button
        startIcon={<AddIcon />}
        onClick={() => set([...lists, { zone: "", enabled: true, ips: false }])}
        disabled={busy || lists.length >= 20}
        sx={{ mt: 1 }}
      >
        <Trans>Add a link blocklist</Trans>
      </Button>
    </>
  );
}

const FEEDS_PREFIX = "urls.feeds.";

/** Where the text of a list's interval waits while it is not a whole number. */
function refreshKey(index: number): string {
  const invalidKey = `${FEEDS_PREFIX}${index}.refreshMinutes`;
  return invalidKey;
}

/** The list whose interval text waits under this key, if it is one. */
function feedIndex(invalidKey: string): number | null {
  const match = /^urls\.feeds\.(\d+)\.refreshMinutes$/.exec(invalidKey);
  return match ? Number(match[1]) : null;
}

/**
 * How often one list is downloaded: a whole number, kept as typed while it
 * isn't one. Its invalid text lives under `urls.feeds`, so replacing the
 * lists clears it.
 */
function RefreshField({ index, value, serverError, onChange, disabled }: { index: number; value: number; serverError: string | undefined; onChange: (minutes: number) => void; disabled: boolean }) {
  const { t, i18n } = useLingui();
  const { text, invalid, change } = useNumberText(refreshKey(index), value, { whole: true });
  const error = invalid ? i18n._(NOT_WHOLE) : serverError;
  return (
    <TextField
      size="small"
      label={t`Download every (minutes)`}
      value={text}
      onChange={(event) => change(event.target.value, (parsed) => onChange(parsed ?? value))}
      error={Boolean(error)}
      helperText={error ?? t`From 15 to 1440.`}
      disabled={disabled}
      sx={{ flex: "1 1 140px" }}
      slotProps={{ htmlInput: numeric }}
    />
  );
}

/** Downloaded lists of dangerous hosts (`urls.feeds`). */
function UrlFeeds() {
  const { t, i18n } = useLingui();
  const { controller, state, draft } = useEngine();
  const feeds = draft?.urls?.feeds ?? [];
  const busy = state.busy === "save";
  /**
   * Replacing the lists clears every text typed under them that is not a
   * number yet: each list this change kept gets its text back, at its new
   * place (`moved` gives it, or null for a list removed or retyped).
   */
  const set = (next: UrlFeed[], moved: (index: number) => number | null) => {
    const kept = Object.entries(state.invalid).flatMap(([invalidKey, text]) => {
      const at = feedIndex(invalidKey);
      const to = at === null ? null : moved(at);
      return to === null ? [] : [[refreshKey(to), text] as const];
    });
    controller.set("urls.feeds", next);
    for (const [invalidKey, text] of kept) controller.setInvalid(invalidKey, text);
  };
  const change = (index: number, patch: Partial<UrlFeed>) =>
    set(
      feeds.map((other, at) => (at === index ? { ...other, ...patch } : other)),
      (at) => (at === index && "refreshMinutes" in patch ? null : at),
    );
  const remove = (index: number) =>
    set(
      feeds.filter((_, at) => at !== index),
      (at) => (at === index ? null : at > index ? at - 1 : at),
    );
  const message = (code: string | undefined) => (code ? i18n._(engineFieldMessage(code)) : undefined);
  const listError = state.fieldErrors["urls.feeds"];
  return (
    <>
      <Box component="ul" aria-label={t`Downloaded link lists`} sx={{ listStyle: "none", m: 0, p: 0 }}>
        {feeds.map((feed, index) => {
          const nameError = message(state.fieldErrors[`urls.feeds[${index}].name`]);
          const urlError = message(state.fieldErrors[`urls.feeds[${index}].url`]);
          const refreshError = message(state.fieldErrors[`urls.feeds[${index}].refreshMinutes`]);
          const name = feed.name.trim() || t`new list`;
          return (
            <Box component="li" key={index} sx={{ display: "flex", gap: 1.5, alignItems: "flex-start", flexWrap: "wrap", py: 1 }}>
              <TextField
                size="small"
                label={t`Name`}
                value={feed.name}
                onChange={(event) => change(index, { name: event.target.value })}
                error={Boolean(nameError)}
                helperText={nameError}
                disabled={busy}
                sx={{ flex: "1 1 140px" }}
              />
              <TextField
                size="small"
                label={t`Address of the list`}
                value={feed.url}
                onChange={(event) => change(index, { url: event.target.value.trim() })}
                error={Boolean(urlError)}
                helperText={urlError}
                disabled={busy}
                sx={{ flex: "3 1 280px" }}
                slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, autoCapitalize: "none" } }}
              />
              <TextField
                select
                size="small"
                label={t`A link on it`}
                value={feed.action}
                onChange={(event) => change(index, { action: event.target.value as FeedAction })}
                disabled={busy}
                sx={{ flex: "1 1 180px" }}
              >
                <MenuItem value="junk">{t`Sends the message to Junk`}</MenuItem>
                <MenuItem value="score">{t`Only adds to the score`}</MenuItem>
              </TextField>
              <RefreshField
                index={index}
                value={feed.refreshMinutes}
                serverError={refreshError}
                onChange={(minutes) => change(index, { refreshMinutes: minutes })}
                disabled={busy}
              />
              <Box sx={{ display: "flex", alignItems: "center", pt: 0.5 }}>
                <Switch
                  checked={feed.enabled}
                  disabled={busy}
                  onChange={(_event, checked) => change(index, { enabled: checked })}
                  slotProps={{ input: { "aria-label": t`Use ${name}` } }}
                />
                <Typography variant="body2">
                  <Trans>On</Trans>
                </Typography>
              </Box>
              <IconButton aria-label={t`Remove ${name}`} onClick={() => remove(index)} disabled={busy}>
                <DeleteOutlineIcon />
              </IconButton>
            </Box>
          );
        })}
      </Box>
      {listError && (
        <Typography variant="body2" color="error" role="alert">
          {i18n._(engineFieldMessage(listError))}
        </Typography>
      )}
      <Button
        startIcon={<AddIcon />}
        onClick={() => set([...feeds, { name: "", url: "", enabled: true, action: "junk", refreshMinutes: 60 }], (at) => at)}
        disabled={busy || feeds.length >= 10}
        sx={{ mt: 1 }}
      >
        <Trans>Add a downloaded list</Trans>
      </Button>
    </>
  );
}

function Form() {
  const { t } = useLingui();
  return (
    <>
      <Surface
        title={t`Phishing protection`}
        description={t`Links and sender names that imitate these domains and brands count against a message: paypa1.example for paypal.com, or "PayPal" as the name of a stranger.`}
        padded
      >
        <EngineSwitch
          path="phishing.includeLocalDomains"
          label={t`Protect every domain this server hosts`}
          description={t`Lookalikes of your own domains are a common trick against your users.`}
          fallback
        />
        <FieldGrid>
          <EngineListField
            path="phishing.protectedDomains"
            label={t`Other protected domains`}
            helperText={t`Registrable domains, one per line, such as example.com.`}
          />
          <EngineListField
            path="phishing.freeMailDomains"
            label={t`Free mail providers`}
            helperText={t`Anybody can have an address there, so they never earn a good reputation and a reply address there is suspicious.`}
          />
        </FieldGrid>
        <Typography variant="subtitle2" component="h3" sx={{ mt: 2 }}>
          <Trans>Brands</Trans>
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          <Trans>A brand's name in a sender or a link counts against a message unless it comes from one of the brand's domains.</Trans>
        </Typography>
        <Brands />
      </Surface>

      <Surface
        title={t`Link reputation`}
        description={t`Nothing ever visits a link. DNS lists are asked about the link's domain or address only, never its path.`}
        padded
      >
        <UrlLists />
        <Typography variant="subtitle2" component="h3" sx={{ mt: 2 }}>
          <Trans>Downloaded lists of dangerous sites</Trans>
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          <Trans>Lists published as files, such as CERT Polska's. The server downloads them over HTTPS and keeps the last good copy when a download fails.</Trans>
        </Typography>
        <UrlFeeds />
        <FieldGrid columns={3}>
          <EngineListField path="urls.blocklist" label={t`Always suspicious`} helperText={t`Domains whose links always count against a message.`} />
          <EngineListField path="urls.allowlist" label={t`Always trusted`} helperText={t`Domains whose links never count against a message.`} />
          <EngineListField path="urls.shorteners" label={t`Link shorteners`} helperText={t`Services that hide where a link goes.`} />
        </FieldGrid>
        <FieldGrid columns={3}>
          <EngineNumberField path="urls.maxLookups" whole label={t`DNS questions per message`} helperText={t`At most 200.`} />
          <EngineNumberField path="urls.cacheSize" whole label={t`Answers kept in memory`} />
          <EngineNumberField path="urls.cacheTtlSeconds" whole label={t`Keep answers for (seconds)`} />
        </FieldGrid>
      </Surface>
    </>
  );
}

/** Protected domains and brands, and the reputation of links. */
export function LinksPanel() {
  return (
    <EngineSection>
      <Form />
    </EngineSection>
  );
}
