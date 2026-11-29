import { RUSTPOST_CONTACTS_CAPABILITY, contactsAccounts, type ContactCard, type Id, type JmapClient } from "@rustpost/jmap-client";
import { bookRefs, PeopleSetError, type BookRef } from "./store.ts";

/**
 * What the reading pane needs to know about an address (contacts.md 7.5):
 * whether it is already a contact of the own account, whether it is in the
 * directory, and where a new contact could go. One request.
 */
export interface AddressLookup {
  contact: { accountId: Id; id: Id } | null;
  directory: { accountId: Id; id: Id } | null;
  /** Own books, default first. */
  books: BookRef[];
}

export async function hasContacts(client: JmapClient): Promise<boolean> {
  const session = await client.session();
  return Boolean(session.capabilities[RUSTPOST_CONTACTS_CAPABILITY]) && contactsAccounts(session).some((account) => account.kind === "own");
}

export async function lookupAddress(client: JmapClient, email: string): Promise<AddressLookup | null> {
  const session = await client.session();
  const accounts = contactsAccounts(session);
  const own = accounts.find((account) => account.kind === "own");
  if (!own) return null;
  const directory = accounts.find((account) => account.kind === "directory");
  const address = email.trim().toLowerCase();
  const batch = client.batch();
  const books = batch.call("AddressBook/get", { accountId: own.id, ids: null });
  const mine = batch.call("ContactCard/query", { accountId: own.id, filter: { operator: "AND", conditions: [{ email: address }, { kind: "individual" }] }, limit: 1 });
  const listed = directory ? batch.call("ContactCard/query", { accountId: directory.id, filter: { email: address }, limit: 1 }) : null;
  const result = await batch.send();
  const ownBooks = result.get(books).list;
  let found: string | undefined;
  let entry: string | undefined;
  try {
    found = result.get(mine).ids[0];
  } catch {
    found = undefined;
  }
  try {
    entry = listed ? result.get(listed).ids[0] : undefined;
  } catch {
    entry = undefined;
  }
  return {
    contact: found ? { accountId: own.id, id: found } : null,
    directory: entry && directory ? { accountId: directory.id, id: entry } : null,
    books: bookRefs([own], { [own.id]: ownBooks }, {}).filter((ref) => ref.book.myRights.mayWrite),
  };
}

/** Creates a card; throws `PeopleSetError` when the server refuses it. */
export async function createContact(client: JmapClient, accountId: Id, body: Record<string, unknown>): Promise<ContactCard> {
  const response = await client.call("ContactCard/set", { accountId, create: { c1: body } });
  const refused = response.notCreated?.c1;
  if (refused) throw new PeopleSetError("c1", refused);
  return { ...(body as unknown as ContactCard), ...response.created?.c1 } as ContactCard;
}

export async function uploadPhoto(client: JmapClient, accountId: Id, photo: Blob): Promise<Id> {
  return (await client.upload(photo, photo.type || "image/jpeg", { accountId })).blobId;
}
