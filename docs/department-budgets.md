# Department Budget Management

Finance Report POC · IDEA-016 · REQ-017 v2

The report computes actuals from the same monthly expense rows as the public
dashboard. A manager can set or revise a private monthly limit independently for
Marketing and Operations, even when there are no expenses. Changing an unsaved
amount does not update the balance. Saving replaces the previous limit for that
manager, month and department. Concurrent saves use the last completed write.

## Developer checks

Run `npm ci`, `npm test`, `npm run check` and `npm run build` with Node 24 or
later. The tests cover report calculations, HTTP permissions, session lifecycle,
input validation and persistence. Browser accessibility and visual checks are
separate.

## Managed QA preparation

Use Forge's full-stack Node runner. It runs the build and starts the server with
`npm start`. In test mode it supplies a disposable account through
`FORGE_QA_EMAIL` and `FORGE_QA_PASSWORD` and a temporary SQLite file through
`DATABASE_URL`. Use the runner's email and password actions for
`#budget-email` and `#budget-password`, then click `#budget-login`.
Keep credentials, session cookies and request headers out of evidence.

Choose the month with `#month`, the department with `#budget-department`, enter
digits in `#budget-limit` and click `#budget-save`. Wait for the limit field to
be enabled after switching and for “Limit saved.” after valid submissions.

| Case  | Action                                                                     | Expected result                                                                                                                                                         |
| ----- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01 | Signed out, select 2026-09                                                 | `#total` shows Rp5.000.000. The spend indicator and sign-in form remain visible. `#budget-lock` says “Sign in to manage budgets”. No private controls or limits appear. |
| AC-02 | Sign in, select 2026-09 and Marketing, save 3000000                        | `#budget-actual` shows Rp2.500.000 and `#budget-variance` says “Rp500.000 remaining” without an alert.                                                                  |
| AC-03 | Select 2026-09 and Operations, save 2000000                                | Actual spend is Rp2.500.000. The balance announces “Rp500.000 over budget” as an alert.                                                                                 |
| AC-04 | Select 2026-10, save 1000000 for Marketing, switch to September and return | Both departments are available. Marketing shows Rp0 spent and Rp1.000.000 remaining.                                                                                    |
| AC-05 | Set a September Marketing limit and try to replace it with -1              | `#budget-error` says “Enter a whole IDR amount of zero or more”. Reload and confirm the saved limit is unchanged.                                                       |

Also check keyboard navigation, a narrow viewport, the difference between unset
and zero, and the public report after `#budget-logout`. Check isolation with the
two local demo accounts. Keep the original synthetic transactions unchanged.

## Hosting

- Without managers, only the public report is available. Supply
  `BUDGET_MANAGERS` at runtime from a secret store as a JSON array of objects
  with `email` and `password` fields. Use unique emails and randomly generated
  passwords of 12–256 characters. The normalized email identifies the manager.
  Never reassign an email to another person while their records remain.
- The browser uses an HTTP-only, same-site session cookie. Sessions are held
  in one server process, expire after 30 minutes and end on restart. Keep this
  pilot on one active instance. Multi-instance use needs a shared session and
  rate-limit store. Terminate HTTPS at the trusted proxy, preserve the public
  host and set `BUDGET_SECURE_COOKIE=1` on HTTPS hosts. Cloud Run enables it
  automatically.
- By default, local server processes use `.data/budgets.sqlite`. Override with
  `BUDGET_DB_PATH` on a persistent local disk that supports SQLite locking.
  For a private mounted filesystem, set `BUDGET_VOLUME` to its existing,
  writable directory outside the web root. This selects the file store instead
  of SQLite. The filesystem must support atomic same-directory replacement
  and read-after-write consistency. Provision the volume with restricted access
  and verify persistence on the target before release. Switching stores does
  not migrate data.
- For the managed database pilot, set `GOOGLE_CLOUD_PROJECT` and explicitly set
  `BUDGET_FIRESTORE_DATABASE` to the provisioned Firestore Native database ID.
  Grant the Cloud Run runtime identity access to that database. The server uses
  Google application credentials supplied by its runtime and stores only the
  amount in documents identified by a hash of manager, month and department.
  Database IAM, backup and recovery, region and billing must be configured and
  verified before use. Selecting both the database and a volume is an error.
- Build the repository Dockerfile from the repository root. It includes the
  browser assets and budget API and runs as the non-root Node user on port 8080.
  Cloud Run with managers requires either the managed Firestore configuration or
  `BUDGET_VOLUME`, because container-local data can be discarded. For a volume,
  the process checks directory access. The operator must verify that the path
  is backed by persistent storage.
- Roll back by restoring the previous approved revision. Retain and protect the
  database or volume and its backups. Verify that the selected prior revision
  supports the configured store before resuming budget writes. The previous
  public-only revision cannot display or update the saved limits.
