import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/**
 * The categories the server's local classifier files mail under, as
 * keywords on the message (`RP-Finance`). The server stores keywords in
 * lower case, and another client may write them in any case: a keyword
 * matches its category whatever its case.
 */
export type CategoryId = "finance" | "shopping" | "personal" | "work" | "development" | "promotions" | "travel" | "invoices" | "actionrequired";

/** The keywords as documented (the server writes them in lower case). */
export type CategoryKeyword =
  | "RP-Finance"
  | "RP-Shopping"
  | "RP-Personal"
  | "RP-Work"
  | "RP-Development"
  | "RP-Promotions"
  | "RP-Travel"
  | "RP-Invoices"
  | "RP-ActionRequired";

/**
 * A colour pair from the theme for a chip: one of the Material roles, or one
 * of the avatar hues (theme.avatars, container/on-container pairs).
 */
export type CategoryTone =
  | { role: "primary" | "secondary" | "tertiary" | "error" }
  | { avatar: number };

export interface Category {
  id: CategoryId;
  /** Matched without regard to case. */
  keyword: CategoryKeyword;
  label: MessageDescriptor;
  tone: CategoryTone;
}

/** In the order chips show. */
export const CATEGORIES: readonly Category[] = [
  { id: "actionrequired", keyword: "RP-ActionRequired", label: msg({ message: "Action required", context: "mail category" }), tone: { role: "error" } },
  { id: "work", keyword: "RP-Work", label: msg({ message: "Work", context: "mail category" }), tone: { role: "primary" } },
  { id: "personal", keyword: "RP-Personal", label: msg({ message: "Personal", context: "mail category" }), tone: { avatar: 5 } },
  { id: "finance", keyword: "RP-Finance", label: msg({ message: "Finance", context: "mail category" }), tone: { avatar: 2 } },
  { id: "invoices", keyword: "RP-Invoices", label: msg({ message: "Invoices", context: "mail category" }), tone: { role: "secondary" } },
  { id: "shopping", keyword: "RP-Shopping", label: msg({ message: "Shopping", context: "mail category" }), tone: { avatar: 1 } },
  { id: "travel", keyword: "RP-Travel", label: msg({ message: "Travel", context: "mail category" }), tone: { avatar: 3 } },
  { id: "development", keyword: "RP-Development", label: msg({ message: "Development", context: "mail category" }), tone: { avatar: 4 } },
  { id: "promotions", keyword: "RP-Promotions", label: msg({ message: "Promotions", context: "mail category" }), tone: { role: "tertiary" } },
];

const BY_KEYWORD = new Map(CATEGORIES.map((category) => [category.keyword.toLowerCase(), category]));

/** The category a keyword stands for, whatever its case; undefined for any other keyword. */
export function categoryOfKeyword(keyword: string): Category | undefined {
  return BY_KEYWORD.get(keyword.toLowerCase());
}

export interface EmailCategory {
  category: Category;
  /**
   * The keywords on the email that stand for it, exactly as the email has
   * them (usually one; two if clients wrote it in different cases). Removing
   * the category removes all of them.
   */
  keywords: string[];
}

/** The categories of an email's keywords, each once, in the order of CATEGORIES. */
export function categoriesOf(keywords: Readonly<Record<string, boolean | undefined>> | null | undefined): EmailCategory[] {
  if (!keywords) return [];
  const found = new Map<CategoryId, EmailCategory>();
  for (const [keyword, set] of Object.entries(keywords)) {
    if (!set) continue;
    const category = categoryOfKeyword(keyword);
    if (!category) continue;
    const entry = found.get(category.id);
    if (entry) entry.keywords.push(keyword);
    else found.set(category.id, { category, keywords: [keyword] });
  }
  return CATEGORIES.flatMap((category) => {
    const entry = found.get(category.id);
    return entry ? [entry] : [];
  });
}
