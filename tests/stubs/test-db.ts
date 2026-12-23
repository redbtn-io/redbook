import { MongoClient, ObjectId, type Db } from "mongodb";

/**
 * A database for repository and migration tests.
 *
 * In memory by default, because CI has no Mongo. Set
 * REDBOOK_TEST_MONGODB_URI to a throwaway LOOPBACK server to run the same
 * tests against the real thing; any other host is refused, since fleet boxes
 * carry the production URI in their environment. MONGODB_URI is never read.
 */
export async function openTestDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const uri = process.env.REDBOOK_TEST_MONGODB_URI;
  if (!uri) return { db: memoryDb() as unknown as Db, close: async () => {} };

  if (!["127.0.0.1", "localhost"].includes(new URL(uri).hostname)) {
    throw new Error("REDBOOK_TEST_MONGODB_URI must be a loopback address");
  }
  const client = await MongoClient.connect(uri);
  const db = client.db(`redbook_test_${new ObjectId()}`);
  return {
    db,
    close: async () => {
      await db.dropDatabase();
      await client.close();
    },
  };
}

type Doc = Record<string, unknown>;

function same(a: unknown, b: unknown): boolean {
  if (a instanceof ObjectId || b instanceof ObjectId) return String(a) === String(b);
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Equality, $exists, $in, and $type: "string", which is all the app queries with here. */
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    const value = doc[key];
    if (wanted && typeof wanted === "object" && !Array.isArray(wanted) && !(wanted instanceof ObjectId)) {
      return Object.entries(wanted).every(([operator, operand]) => {
        if (operator === "$exists") return key in doc === operand;
        if (operator === "$type" && operand === "string") {
          return [value].flat().some((entry) => typeof entry === "string");
        }
        if (operator === "$in") return (operand as unknown[]).some((entry) => same(value ?? null, entry));
        throw new Error(`Unsupported operator ${operator}`);
      });
    }
    return same(value, wanted);
  });
}

function apply(doc: Doc, update: Record<string, Doc>): void {
  for (const [operator, fields] of Object.entries(update)) {
    if (operator === "$set") Object.assign(doc, structuredCloneKeepingIds(fields));
    else if (operator === "$unset") for (const key of Object.keys(fields)) delete doc[key];
    else if (operator !== "$setOnInsert") throw new Error(`Unsupported update ${operator}`);
  }
}

function structuredCloneKeepingIds(doc: Doc): Doc {
  return Object.fromEntries(
    Object.entries(doc).map(([key, value]) => [
      key,
      value instanceof ObjectId ? value : value === undefined ? null : structuredClone(value),
    ]),
  );
}

function memoryDb() {
  const store = new Map<string, Doc[]>();
  return {
    collection(name: string) {
      if (!store.has(name)) store.set(name, []);
      const docs = store.get(name)!;
      const cursor = (found: Doc[]) => ({
        sort(spec: Record<string, 1 | -1>) {
          const sorted = [...found].sort((a, b) => {
            for (const [key, direction] of Object.entries(spec)) {
              const order = String(a[key] ?? "").localeCompare(String(b[key] ?? ""));
              if (order !== 0) return order * direction;
            }
            return 0;
          });
          return cursor(sorted);
        },
        limit: (count: number) => cursor(found.slice(0, count)),
        toArray: async () => found.map(structuredCloneKeepingIds),
      });
      return {
        find: (filter: Doc = {}) => cursor(docs.filter((doc) => matches(doc, filter))),
        async findOne(filter: Doc) {
          const doc = docs.find((entry) => matches(entry, filter));
          return doc ? structuredCloneKeepingIds(doc) : null;
        },
        countDocuments: async (filter: Doc = {}) => docs.filter((doc) => matches(doc, filter)).length,
        async insertOne(doc: Doc) {
          const _id = doc._id ?? new ObjectId();
          docs.push(structuredCloneKeepingIds({ _id, ...doc }));
          return { insertedId: _id };
        },
        async insertMany(many: Doc[]) {
          for (const doc of many) docs.push(structuredCloneKeepingIds({ _id: new ObjectId(), ...doc }));
        },
        async updateOne(filter: Doc, update: Record<string, Doc>, options: { upsert?: boolean } = {}) {
          const doc = docs.find((entry) => matches(entry, filter));
          if (doc) {
            const before = JSON.stringify(doc);
            apply(doc, update);
            return { modifiedCount: before === JSON.stringify(doc) ? 0 : 1, upsertedCount: 0 };
          }
          if (!options.upsert) return { modifiedCount: 0, upsertedCount: 0 };
          const created: Doc = { _id: new ObjectId(), ...filter, ...update.$setOnInsert };
          apply(created, update);
          docs.push(created);
          return { modifiedCount: 0, upsertedCount: 1 };
        },
        async findOneAndUpdate(
          filter: Doc,
          update: Record<string, Doc>,
          options: { returnDocument: "before" | "after"; upsert?: boolean },
        ) {
          const doc = docs.find((entry) => matches(entry, filter));
          if (!doc && options.upsert) await this.updateOne(filter, update, options);
          if (!doc) return null;
          const before = structuredCloneKeepingIds(doc);
          apply(doc, update);
          return options.returnDocument === "before" ? before : structuredCloneKeepingIds(doc);
        },
        /** Only the shape the migration uses: copy one field into another. */
        async updateMany(filter: Doc, [stage]: Array<{ $set: Record<string, string> }>) {
          const found = docs.filter((doc) => matches(doc, filter));
          for (const doc of found) {
            for (const [key, from] of Object.entries(stage.$set)) doc[key] = doc[from.slice(1)];
          }
          return { modifiedCount: found.length };
        },
        async deleteOne(filter: Doc) {
          const index = docs.findIndex((doc) => matches(doc, filter));
          if (index >= 0) docs.splice(index, 1);
          return { deletedCount: index >= 0 ? 1 : 0 };
        },
        async deleteMany(filter: Doc) {
          const keep = docs.filter((doc) => !matches(doc, filter));
          const deletedCount = docs.length - keep.length;
          docs.splice(0, docs.length, ...keep);
          return { deletedCount };
        },
      };
    },
  };
}
