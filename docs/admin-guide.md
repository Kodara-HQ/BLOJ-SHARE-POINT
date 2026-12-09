# Administrator guide

For the people who run DMCS from the **Administration** area of the web app: Super and Company
Administrators, and Department Heads/Admins for their own departments. Server tasks (installs,
releases, backups, VPN) are in the [runbooks](runbooks/operations.md). What each role may do is
defined in [docs/03](03-roles-and-permissions.md).

You only see the Administration tabs your role allows. Every change you make here is recorded in
the **Activity log** with your name, the time and your address.

## Signing in

People sign in with their **Employee ID** and password, for example `FIN-0042`. Upper or lower
case doesn't matter. Administrators (and any role listed under Settings → "Roles that must use
two-step verification") also enter a 6-digit code from an authenticator app. A first-time
administrator is asked to set this up straight after signing in.

"Forgot your password?" asks for the **email address**, because that's where the reset link goes.

## People (Users)

**Add someone:** Users → *Add employee*. Enter their Employee ID (the staff number they will
sign in with: letters, digits, `.`, `_`, `-`), work email, name, department, role and a starting
password (type one, or press *Generate*). Nothing is emailed: give them the Employee ID and password
yourself. The account works straight away. Leave *Ask them to choose their own password the first
time they sign in* ticked so only they know their password afterwards.

**Change details:** open the person. You can correct the Employee ID (they sign in with the new
one from then on; tell them), email, name, job title, phone and department.

**Roles:** a person can hold several roles. Department-scoped roles (Department Head, Department
Admin) need a department. You can't grant a role ranked as high as or higher than your own.

**Account actions** (on the person's page):

| Action | When | Effect |
|---|---|---|
| Set password | They forgot it, or the account shows **No password yet** | You type or generate a new password and give it to them; they're signed out everywhere and, if ticked, choose their own at next sign-in |
| Reset two-step verification | Lost phone | They must set it up again at next sign-in |
| Unlock | Locked after too many failed attempts (Settings → lockout) | They can try again at once |
| Deactivate | They left, or are on long leave | Signed out everywhere, can't sign in; their documents stay where they are |
| Activate | They came back | Can sign in again |

**Delete user** (Super Admin only, on a deactivated person's page): choose who receives their
documents (including My Documents and the Recycle Bin), type their Employee ID and confirm. This
can't be undone. The activity log keeps its entries. Deactivating is usually enough; delete when
the account should disappear completely (test accounts, duplicates). When someone leaves,
also revoke their VPN access (operations runbook).

## Departments and groups

**Departments** have a code (used in the storage folders), a name, an optional head and an
optional storage quota. Department Heads manage their own department's members.

**Groups** are named sets of people across departments (e.g. "Audit committee"). Share a folder
with a group instead of with each person; adding someone to the group gives them access at once.

## Roles & permissions

The built-in roles and what they allow are listed here. Super Administrators can adjust which
permissions a role has. Changes apply within a minute to everyone with that role. Be careful:
everything a role allows, everyone holding it can do.

## Approval workflows

Define the steps a document goes through before it is approved (e.g. Department Head, then
Finance). People choose a workflow when they submit a document for review. Overdue steps send
reminders automatically.

## Retention

Retention policies apply to documents not changed for a given time, optionally only in one
department or category. Each policy either **flags for review** (the owner is notified),
**archives** (read-only) or **moves to the Recycle Bin**. Locked documents and documents under
review are skipped. Policies run every hour; the Activity log shows every document they touched.

Check your organisation's legal retention periods (e.g. Finance records) before creating a policy
that moves documents to the Recycle Bin.

## Activity log and login history

**Activity log:** who did what, filterable by person, action, document and date. *Export CSV*
downloads the filtered list (up to 10,000 rows); the export itself is logged. Department Heads
see only their departments' activity.

**Login history:** every sign-in attempt, successful or not, with the Employee ID typed, the
address and the browser. "Failed attempts only" plus the 24-hour summary shows guessing or a
forgotten password quickly. Search by Employee ID or email.

## Backups

Shows every backup run reported by the server's scheduled jobs: nightly database dump, nightly
document snapshot to the NAS and offsite, daily integrity check, monthly restore drill. A
**Failed** or **Warning** run also notifies you in the bell. The fix is a server task: see the
[operations runbook](runbooks/operations.md) or call IT.

## Settings

| Setting | Meaning |
|---|---|
| External sharing | Whether people may create links for people outside the company |
| Maximum upload size | Per file |
| Recycle Bin days | How long deleted items can be restored before they are purged |
| Lockout threshold / minutes | Failed sign-ins before an account is locked, and for how long |
| Roles that must use two-step verification | Super Administrator is always included |
| Session idle minutes / maximum days | When people must sign in again |
| ONLYOFFICE autosave | Whether open documents are saved as new versions periodically while being edited |

Changes take effect within 30 seconds and are recorded in the Activity log with the old and new
values. The lower part of the page shows server facts (email configured, online editing on,
malware scanning on, site address); those are changed on the server, not here.
