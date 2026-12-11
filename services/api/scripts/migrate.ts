// SPDX-License-Identifier: AGPL-3.0-or-later
import { connect, runMigrations } from "../src/db/client.js";

const url = process.env.SWAR_DATABASE_URL;
if (!url) throw new Error("SWAR_DATABASE_URL is required");
const database = connect(url, { max: 1 });
await runMigrations(database);
await database.close();
console.log("migrations applied");
