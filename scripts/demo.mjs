import { randomBytes } from "node:crypto";
import { createReportServer } from "../server.mjs";

if (!process.stdout.isTTY)
  throw new Error("Run the demo in a private terminal");
const managers = ["marketing", "operations"].map((name) => ({
  email: name + "@example.test",
  password: randomBytes(18).toString("base64url"),
}));
const server = createReportServer(undefined, {
  managers,
  database: ".data/demo.sqlite",
});
const port = Number(process.env.PORT ?? 4173);
server.listen(port, "127.0.0.1", () => {
  console.log(`Open http://127.0.0.1:${port} in a private browser window.`);
  console.log(
    "Local demo only. Sign in with either manager. Passwords rotate on restart.",
  );
  for (const account of managers) console.log(account.email, account.password);
});
