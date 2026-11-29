import { Trans, useLingui } from "@lingui/react/macro";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { CALENDAR_KEYS } from "../calendar/shortcuts.ts";
import { CRYPTO_KEYS } from "../crypto/shortcuts.ts";
import { SHORTCUT_KEYS } from "../mail/shortcuts.ts";
import { PEOPLE_KEYS } from "../people/shortcuts.ts";
import { RULE_KEYS } from "../settings/rules/shortcuts.ts";

type Row = [keys: string[], description: string];

function Group({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <Box component="section" sx={{ breakInside: "avoid", mb: 2.5 }}>
      <Typography variant="subtitle2" component="h3" color="text.secondary" sx={{ mb: 1 }}>
        {title}
      </Typography>
      <Box component="dl" sx={{ m: 0, display: "grid", gridTemplateColumns: "auto 1fr", columnGap: 2.5, rowGap: 1, alignItems: "center" }}>
        {rows.map(([keys, description]) => (
          <Box key={description} sx={{ display: "contents" }}>
            <Box component="dt" sx={{ display: "flex", gap: 0.5, flexWrap: "wrap" }} dir="ltr">
              {keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </Box>
            <Typography component="dd" sx={{ m: 0, fontSize: 14 }}>
              {description}
            </Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("sm"));
  const keys = SHORTCUT_KEYS;
  const navigate: Row[] = [
    [[keys.next], t`Next message`],
    [[keys.previous], t`Previous message`],
    [["↑", "↓"], t`Move in the message list`],
    [[keys.extendUp, keys.extendDown], t`Extend the selection`],
    [[t`Enter`], t`Open the selected message`],
    [[t`Esc`], t`Close the message, clear the selection or the search`],
    [[keys.search], t`Search`],
    [[keys.help], t`Show keyboard shortcuts`],
  ];
  const select: Row[] = [
    [[keys.toggleSelect, t`Space`], t`Select or unselect the message`],
    [[keys.selectAll], t`Select all messages in this view`],
    [[keys.contextMenu], t`Open the actions menu`],
  ];
  const organize: Row[] = [
    [[keys.delete, keys.deleteAlt], t`Delete`],
    [[keys.archive], t`Archive`],
    [[keys.move], t`Move to a folder`],
    [[keys.junk], t`Mark as junk, or not junk in Junk`],
    [[keys.toggleRead], t`Mark as read or unread`],
    [[keys.markRead], t`Mark as read`],
    [[keys.markUnread], t`Mark as unread`],
    [[keys.toggleFlag], t`Flag or unflag`],
  ];
  const write: Row[] = [
    [[keys.compose], t`New message`],
    [[keys.reply], t`Reply`],
    [[keys.replyAll], t`Reply all`],
    [[keys.forward], t`Forward`],
    [[keys.send], t`Send (in a message)`],
    [[keys.save], t`Save the draft`],
    [[keys.link], t`Insert a link`],
  ];
  const folders: Row[] = [
    [["→", "←"], t`Expand or collapse a folder`],
    [[keys.rename], t`Rename the folder`],
    [[t`Del`], t`Delete the folder`],
  ];
  const cal = CALENDAR_KEYS;
  const calendar: Row[] = [
    [[cal.day, cal.workweek, cal.week, cal.month], t`Day, work week, week, month view`],
    [[cal.today], t`Go to today`],
    [[cal.next, cal.nextAlt], t`Next period`],
    [[cal.previous, cal.previousAlt], t`Previous period`],
    [[cal.new], t`New event`],
    [["←", "→", "↑", "↓"], t`Move through days and half hours`],
    [[t`Enter`], t`Create an event on a slot, or open the event`],
    [[t`Tab`], t`Go through the events of the day`],
    [[cal.edit], t`Edit the event`],
    [[t`Del`, cal.deleteAlt], t`Delete the event`],
    [[cal.moveEvent], t`Move the event by 15 minutes or a day`],
    [[cal.resizeEvent], t`Change when the event ends`],
    [[t`Esc`], t`Close the event, or cancel a drag`],
  ];
  const ppl = PEOPLE_KEYS;
  const people: Row[] = [
    [[ppl.new], t`New contact`],
    [[ppl.newGroup], t`New group`],
    [[ppl.next, ppl.previous, "↑", "↓"], t`Next or previous contact`],
    [[t`Enter`], t`Open the contact`],
    [[ppl.edit], t`Edit the contact`],
    [[ppl.message], t`New message to the contact or the selection`],
    [[t`Del`, ppl.deleteAlt], t`Delete, after a confirmation`],
    [[ppl.toggleSelect, t`Space`], t`Select or unselect the contact`],
    [[t`A letter`], t`Go to the first contact starting with it (Shift+letter for j, k, n…)`],
    [[t`Esc`], t`Close the editor, or clear the selection`],
  ];
  const rules: Row[] = [
    [["↑", "↓"], t`Move between rules`],
    [[RULE_KEYS.moveUp, RULE_KEYS.moveDown], t`Move the rule up or down`],
    [[t`Space`], t`Turn the rule on or off`],
    [[t`Enter`], t`Edit the rule`],
    [[t`Del`], t`Delete the rule`],
    [[RULE_KEYS.menu], t`Open the rule's menu`],
    [[RULE_KEYS.save], t`Save the rule or the script`],
    [[t`Esc`], t`Close the dialog`],
  ];
  // docs/crypto.md 7.6.
  const encryption: Row[] = [
    [[...CRYPTO_KEYS.encrypt], t`Encrypt or not (in a message)`],
    [[...CRYPTO_KEYS.sign], t`Sign or not (in a message)`],
    [[...CRYPTO_KEYS.lock], t`Lock your keys now`],
  ];
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="shortcuts-title" maxWidth="md" fullWidth fullScreen={narrow}>
      <DialogTitle id="shortcuts-title">
        <Trans>Keyboard shortcuts</Trans>
      </DialogTitle>
      <DialogContent sx={{ columnCount: { xs: 1, md: 2 }, columnGap: 5 }}>
        <Group title={t`Navigate`} rows={navigate} />
        <Group title={t`Select`} rows={select} />
        <Group title={t`Organize`} rows={organize} />
        <Group title={t`Write`} rows={write} />
        <Group title={t`Folders`} rows={folders} />
        <Group title={t`Calendar`} rows={calendar} />
        <Group title={t`People`} rows={people} />
        <Group title={t`Rules`} rows={rules} />
        <Group title={t`Encryption`} rows={encryption} />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>{t`Close`}</Button>
      </DialogActions>
    </Dialog>
  );
}
