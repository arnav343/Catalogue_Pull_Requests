import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db, sql } from "../src/db/client";

async function main() {
  await migrate(db, { migrationsFolder: "drizzle" });
  console.log("migrations applied");
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => sql.end());
