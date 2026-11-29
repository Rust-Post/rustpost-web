import type { Action, ActionType, Condition, ConditionField, Rule } from "./sieve.ts";

/**
 * The rule editor's form state: strings as typed, converted to a `Rule`
 * on save. A rule converts to a draft and back unchanged.
 */

export type ConditionOp = "contains" | "notContains" | "is" | "isNot" | "exists" | "notExists" | "over" | "under";

export interface ConditionDraft {
  key: string;
  field: ConditionField;
  op: ConditionOp;
  value: string;
  /** Header name, for `header`. */
  name: string;
  /** Size, for `size`. */
  amount: string;
  unit: "KB" | "MB";
}

export interface ActionDraft {
  key: string;
  type: ActionType;
  mailboxId: string;
  path: string;
  keyword: string;
  to: string[];
  /** The address being typed, not yet a chip. */
  pending: string;
  keepCopy: boolean;
}

export interface RuleDraft {
  id: string;
  name: string;
  /** False once the user typed a name: then it no longer follows the first condition. */
  nameTouched: boolean;
  enabled: boolean;
  match: "all" | "any";
  conditions: ConditionDraft[];
  exceptions: ConditionDraft[];
  actions: ActionDraft[];
  stop: boolean;
}

export const FIELD_OPS: Record<ConditionField, ConditionOp[]> = {
  from: ["contains", "notContains", "is", "isNot"],
  toCc: ["contains", "notContains", "is", "isNot"],
  subject: ["contains", "notContains", "is", "isNot"],
  header: ["contains", "notContains", "is", "isNot", "exists", "notExists"],
  listId: ["contains", "notContains", "is", "isNot"],
  body: ["contains", "notContains"],
  size: ["over", "under"],
  attachment: ["is", "isNot"],
  spam: ["is", "isNot"],
};

export const FIELDS: ConditionField[] = ["from", "toCc", "subject", "header", "listId", "body", "size", "attachment", "spam"];
export const ACTIONS: ActionType[] = ["move", "copy", "delete", "markRead", "flag", "keyword", "forward", "discard"];

let counter = 0;
export const draftKey = () => `k${++counter}`;

export function emptyCondition(field: ConditionField = "from"): ConditionDraft {
  return { key: draftKey(), field, op: FIELD_OPS[field][0]!, value: "", name: "", amount: "", unit: "MB" };
}

export function emptyAction(type: ActionType = "move"): ActionDraft {
  return { key: draftKey(), type, mailboxId: "", path: "", keyword: "", to: [], pending: "", keepCopy: true };
}

export function conditionDraft(condition: Condition): ConditionDraft {
  const draft = emptyCondition(condition.field);
  switch (condition.field) {
    case "header":
      return { ...draft, name: condition.name, op: condition.op, value: condition.value ?? "" };
    case "size": {
      const mb = condition.bytes % (1024 * 1024) === 0;
      return { ...draft, op: condition.op, amount: String(mb ? condition.bytes / (1024 * 1024) : condition.bytes / 1024), unit: mb ? "MB" : "KB" };
    }
    case "attachment":
    case "spam":
      return { ...draft, op: condition.value ? "is" : "isNot" };
    default:
      return { ...draft, op: condition.op, value: condition.value };
  }
}

export function toCondition(draft: ConditionDraft): Condition {
  switch (draft.field) {
    case "header":
      return draft.op === "exists" || draft.op === "notExists"
        ? { field: "header", name: draft.name.trim(), op: draft.op }
        : { field: "header", name: draft.name.trim(), op: draft.op as "contains", value: draft.value };
    case "size": {
      const amount = Number(draft.amount.replace(",", "."));
      return { field: "size", op: draft.op === "under" ? "under" : "over", bytes: Number.isFinite(amount) ? Math.round(amount * (draft.unit === "MB" ? 1024 * 1024 : 1024)) : NaN };
    }
    case "attachment":
    case "spam":
      return { field: draft.field, op: "is", value: draft.op === "is" };
    case "body":
      return { field: "body", op: draft.op === "notContains" ? "notContains" : "contains", value: draft.value };
    default:
      return { field: draft.field, op: draft.op as "contains", value: draft.value };
  }
}

export function actionDraft(action: Action): ActionDraft {
  const draft = emptyAction(action.type);
  switch (action.type) {
    case "move":
    case "copy":
      return { ...draft, mailboxId: action.mailboxId, path: action.path };
    case "keyword":
      return { ...draft, keyword: action.value };
    case "forward":
      return { ...draft, to: [...action.to], keepCopy: action.keepCopy };
    default:
      return draft;
  }
}

/** Addresses typed but not yet turned into chips count too. */
export function draftAddresses(draft: ActionDraft): string[] {
  const pending = draft.pending.split(/[\s,;]+/).map((part) => part.trim()).filter(Boolean);
  return [...draft.to, ...pending];
}

export function toAction(draft: ActionDraft): Action {
  switch (draft.type) {
    case "move":
    case "copy":
      return { type: draft.type, mailboxId: draft.mailboxId, path: draft.path };
    case "keyword":
      return { type: "keyword", value: draft.keyword.trim().toLowerCase() };
    case "forward":
      return { type: "forward", to: draftAddresses(draft), keepCopy: draft.keepCopy };
    default:
      return { type: draft.type };
  }
}

export function ruleDraft(rule: Rule): RuleDraft {
  return {
    id: rule.id,
    name: rule.name,
    nameTouched: true,
    enabled: rule.enabled,
    match: rule.match,
    conditions: rule.conditions.map(conditionDraft),
    exceptions: rule.exceptions.map(conditionDraft),
    actions: rule.actions.map(actionDraft),
    stop: rule.stop,
  };
}

export function newRuleDraft(id: string): RuleDraft {
  return { id, name: "", nameTouched: false, enabled: true, match: "all", conditions: [emptyCondition()], exceptions: [], actions: [emptyAction()], stop: true };
}

export function toRule(draft: RuleDraft): Rule {
  return {
    id: draft.id,
    name: draft.name.trim(),
    enabled: draft.enabled,
    match: draft.match,
    conditions: draft.conditions.map(toCondition),
    exceptions: draft.exceptions.map(toCondition),
    actions: draft.actions.map(toAction),
    stop: draft.stop,
  };
}
