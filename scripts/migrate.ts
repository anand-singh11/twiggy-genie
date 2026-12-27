import "./_env";
import { getDb } from "../src/server/db";
import { migrate } from "../src/server/db/migrate";

async function main() {

  const db = await getDb();
  const r = await migrate(db);
  console.log(`[migrate] driver=${db.driver} applied=${r.applied.length ? r.applied.join(", ") : "nothing (up to date)"} current=${r.current}`);
  await db.close();

}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
