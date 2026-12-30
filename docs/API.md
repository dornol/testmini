# API Reference

This document is the authoritative reference for all HTTP API endpoints exposed by this SvelteKit application. All endpoints are prefixed with `/api`.

---

## Table of Contents

1. [Authentication](#authentication)
   - [Session-based auth](#session-based-authentication)
   - [API key auth](#api-key-authentication)
   - [Roles and permissions](#roles-and-permissions)
   - [Rate limiting](#rate-limiting)
   - [Request body size limit](#request-body-size-limit)
   - [Security headers](#security-headers)
2. [Health](#health)
3. [Projects](#projects)
4. [Test Cases](#test-cases)
   - [CRUD](#test-case-crud)
   - [Clone](#clone-test-case)
   - [Versions (diff)](#test-case-versions)
   - [Export / Import](#test-case-export--import)
   - [Bulk operations](#bulk-operations)
   - [Reorder](#reorder-test-cases)
   - [Lock](#test-case-lock)
   - [Comments](#test-case-comments)
5. [Test Case Groups](#test-case-groups)
6. [Tags](#tags)
7. [Test Runs](#test-runs)
   - [CRUD](#test-run-crud)
   - [Clone](#clone-test-run)
   - [Retest](#retest-test-run)
   - [Executions](#executions)
   - [Execution status](#execution-status)
   - [Failure details](#failure-details)
   - [Export (CSV)](#test-run-export)
   - [Execution comments](#execution-comments)
   - [Real-time events (SSE)](#real-time-events)
7. [Test Suites](#test-suites)
8. [Reports](#reports)
9. [Attachments](#attachments)
10. [Users](#users)
11. [Admin](#admin)
12. [Notifications](#notifications)
13. [Templates](#templates)
14. [Dashboard Layout](#dashboard-layout)
15. [API Keys](#api-keys)
16. [Automation](#automation)
17. [Priority Configuration](#priority-configuration)
18. [Environment Configuration](#environment-configuration)
19. [Test Plans](#test-plans)
20. [MCP Server](#mcp-server)
21. [Webhooks](#webhooks)
22. [Issue Tracker](#issue-tracker)
23. [Issue Links](#issue-links)
24. [Requirements (Traceability)](#requirements-traceability)
25. [Saved Filters](#saved-filters)
26. [Report Export & Sharing](#report-export--sharing)
27. [Report Schedules](#report-schedules)
28. [Issue Link Status Sync](#issue-link-status-sync)
29. [Inbound Issue Webhooks](#inbound-issue-webhooks)
30. [Parameterized Tests](#parameterized-tests)
    - [Parameters](#test-case-parameters)
    - [Data Sets](#test-case-data-sets)
    - [Shared Data Sets](#shared-data-sets)
31. [Custom Fields](#custom-fields)
32. [Execution Comments](#execution-comments)
33. [Branding](#branding)
34. [Exploratory Sessions](#exploratory-sessions)
35. [Approval Workflow](#approval-workflow)
36. [Teams](#teams)
37. [Column Settings](#column-settings)
38. [Releases](#releases)
39. [Test Plan Sign-off](#test-plan-sign-off)
40. [Retest on Defect Fix](#retest-on-defect-fix)
41. [Retest Comparison](#retest-comparison)
42. [Reports Analytics](#reports-analytics)
43. [Risk Assessment](#risk-assessment)
44. [Test Cycles](#test-cycles)
44. [Modules](#modules)
45. [Cross-Environment Runs](#cross-environment-runs)
46. [Environment Matrix](#environment-matrix)

---

## Authentication

### Session-based Authentication

The majority of endpoints require a valid browser session established via Better Auth. Unauthenticated requests receive `401 Authentication required`. All session cookies are set by the auth routes under `/auth/**`.

`App.Locals` carries the authenticated user in `locals.user`. The helper `requireAuth(locals)` used in every route handler throws `401` when no session is present.

### API Key Authentication

The two automation endpoints (`POST /api/automation/results` and `POST /api/automation/webhook`) accept project-scoped API keys instead of a session. The key must be sent in the `Authorization` header:

```
Authorization: Bearer tmk_<key>
```

Keys are generated from the API Keys management interface (see [API Keys](#api-keys)). The raw key is shown **once** at creation time and cannot be retrieved again. Internally keys are stored as a SHA-256 hash.

### Change requests need an `Origin` or a `Content-Type`

SvelteKit 3 refuses a `POST`, `PUT`, `PATCH` or `DELETE` that carries neither an `Origin` header nor a `Content-Type` (it cannot tell the request from a forged cross-site one), whatever credentials it has. A browser always sends `Origin`, and a request with a JSON body sends `Content-Type: application/json`, so those are unaffected. A script that sends a body-less request has to add one of them:

```bash
curl -X DELETE https://qa.example.com/api/projects/12 \
  -H "Cookie: <session cookie>" \
  -H "Content-Type: application/json"
```

Before the upgrade to SvelteKit 3 such a request was accepted. An MCP client that ends its session with `DELETE /api/mcp` and sends neither header now gets `403`, so the session is not closed at once; the server drops it after 30 minutes without requests.

### Roles and Permissions

Every project member has exactly one of the following roles. Global `admin` users bypass all project-level role checks.

| Role | Description |
|---|---|
| `PROJECT_ADMIN` | Full project control — create/delete everything, manage members and API keys |
| `QA` | Create/edit test cases, runs, suites, templates; cannot delete projects or API keys |
| `DEV` | Create/edit test cases and runs; limited write access |
| `VIEWER` | Read-only access to all project resources |

Auth helpers used throughout:

- `requireAuth(locals)` — 401 if no session
- `requireProjectAccess(user, projectId)` — 403 if user is not a project member
- `requireProjectRole(user, projectId, roles)` — 403 if user role is not in `roles`

### Rate Limiting

All rate limits are applied per IP address and enforced via an in-memory sliding window. When a limit is exceeded the server responds with `429 Too Many Requests`.

| Rule | Applies to | Limit (session) | Limit (API key) |
|---|---|---|---|
| `auth:sign-in` | `POST /auth/sign-in/**` | 10 req/min | — |
| `auth:sign-up` | `POST /auth/sign-up/**` | 10 req/min | — |
| `auth:password` | `POST` endpoints ending with `/changePassword` | 5 req/min | — |
| `api:profile` | `PUT`/`PATCH` on `/api/users/me/*` | 20 req/min | — |
| `api:attachments` | `/api/attachments` | 30 req/min | 100 req/min |
| `api:bulk` | Bulk operation endpoints | 20 req/min | 60 req/min |
| `api:general` | All other `/api/**` endpoints | 100 req/min | 300 req/min |

### Request Body Size Limit

All JSON request bodies parsed via `parseJsonBody()` are limited to **1 MB**. Requests exceeding this limit receive `413 Payload Too Large`:

```json
{ "error": "Request body too large (max 1MB)" }
```

### Security Headers

Every response includes the following security headers:

| Header | Value | Purpose |
|---|---|---|
| `X-Frame-Options` | `DENY` | Prevents clickjacking by disallowing embedding in frames |
| `X-Content-Type-Options` | `nosniff` | Prevents MIME-type sniffing |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Limits referrer information sent to external origins |
| `X-XSS-Protection` | `1; mode=block` | Enables browser XSS filtering |

---

## Health

### `GET /api/health`

No authentication required. Checks database connectivity.

**Response 200**
```json
{ "status": "ok" }
```

**Response 503**
```json
{ "status": "error", "message": "Database connection failed" }
```

---

## Projects

### `GET /api/projects`

List projects visible to the authenticated user. Non-admins only see projects they are a member of.

**Auth:** Session required

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `page` | integer | `1` | Page number (1-based) |
| `limit` | integer | `12` | Results per page (max 50) |
| `search` | string | `""` | Filter by name (case-insensitive substring) |
| `active` | boolean | `true` | `false` returns deactivated projects |

**Response 200**
```json
{
  "data": [
    {
      "id": 1,
      "name": "My Project",
      "description": "Optional description",
      "active": true,
      "createdBy": "user-abc",
      "createdAt": "2025-01-15T10:00:00.000Z",
      "memberCount": 4
    }
  ],
  "meta": {
    "page": 1,
    "limit": 12,
    "total": 42,
    "totalPages": 4
  }
}
```

---

### `POST /api/projects`

Create a new project. The creator is automatically added as `PROJECT_ADMIN`.

**Auth:** Session required

**Request body**
```json
{
  "name": "My New Project",
  "description": "Optional, max 1000 chars"
}
```

| Field | Type | Required | Constraints |
|---|---|---|---|
| `name` | string | Yes | 1–100 characters |
| `description` | string | No | max 1000 characters |

**Response 201**
```json
{
  "data": {
    "id": 42,
    "name": "My New Project",
    "description": "Optional, max 1000 chars",
    "active": true,
    "createdBy": "user-abc",
    "createdAt": "2025-01-15T10:00:00.000Z"
  }
}
```

**Response 400** — validation error
```json
{ "error": { "name": ["Project name is required"] } }
```

---

### `GET /api/projects/:projectId`

Get details for a single project.

**Auth:** Session + project membership

**Response 200**
```json
{
  "data": {
    "id": 1,
    "name": "My Project",
    "description": "...",
    "active": true,
    "createdBy": "user-abc",
    "createdAt": "2025-01-15T10:00:00.000Z",
    "memberCount": 4
  }
}
```

---

### `PATCH /api/projects/:projectId`

Update project name and/or description.

**Auth:** Session + `PROJECT_ADMIN`

**Request body**
```json
{
  "name": "Renamed Project",
  "description": "Updated description"
}
```

**Response 200**
```json
{ "data": { ...updatedProject } }
```

---

### `DELETE /api/projects/:projectId`

Soft-delete a project (sets `active = false`).

**Auth:** Session + `PROJECT_ADMIN`

**Response 200**
```json
{ "data": { ...deactivatedProject } }
```

---

## Test Cases

### Test Case CRUD

#### `GET /api/projects/:projectId/test-cases/:testCaseId`

Get full test case detail including the latest version, version history summary, assigned tags, project tags, assigned users, and project member list.

**Auth:** Session required (any project member)

**Response 200**
```json
{
  "testCase": {
    "id": 10,
    "key": "TC-0001",
    "automationKey": "login_happy_path",
    "approvalStatus": "APPROVED",
    "createdAt": "2025-01-15T10:00:00.000Z",
    "latestVersion": {
      "id": 100,
      "versionNo": 3,
      "title": "User can log in with valid credentials",
      "precondition": "User account exists and is active",
      "steps": [
        { "order": 1, "action": "Navigate to /login", "expected": "Login form is displayed" },
        { "order": 2, "action": "Enter valid email and password", "expected": "Fields accept input" },
        { "order": 3, "action": "Click Submit", "expected": "User is redirected to the dashboard" }
      ],
      "expectedResult": "User is authenticated and lands on /dashboard",
      "priority": "HIGH",
      "stepFormat": "STEPS",
      "revision": 3
    }
  },
  "versions": [
    { "id": 100, "versionNo": 3, "title": "...", "priority": "HIGH", "updatedBy": "Alice", "createdAt": "..." }
  ],
  "assignedTags": [{ "id": 5, "name": "smoke", "color": "#22c55e" }],
  "projectTags": [{ "id": 5, "name": "smoke", "color": "#22c55e" }],
  "assignedAssignees": [{ "userId": "u-1", "userName": "Alice", "userImage": null }],
  "projectMembers": [{ "userId": "u-1", "userName": "Alice", "userImage": null }]
}
```

---

#### `PATCH /api/projects/:projectId/test-cases/:testCaseId`

Partial update of a test case. Updating `title` or `priority` creates a new version to preserve history. Updating `key` or `automationKey` modifies the test case record directly (no new version).

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body** (all fields optional)
```json
{
  "key": "TC-0099",
  "title": "New title",
  "priority": "CRITICAL",
  "automationKey": "my_test_key"
}
```

| Field | Type | Description |
|---|---|---|
| `key` | string | Must be unique within the project |
| `title` | string | Creates a new version |
| `priority` | `string` (project-configured priority name, e.g. `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`) | Creates a new version |
| `automationKey` | `string \| null` | Must be unique within the project |
| `customFields` | object | Partial custom field update; merged with existing values, `null` entries are removed |

**Response 200**
```json
{ "success": true }
```

**Response 409** — key/automationKey conflict
```json
{ "error": "Key already exists in this project" }
```

---

#### `PUT /api/projects/:projectId/test-cases/:testCaseId`

Full update of test case content (title, precondition, steps, expectedResult, priority). Always creates a new version. Implements optimistic concurrency via `revision` field — submit the `revision` number from the latest version you read, and the server rejects the write if another user has since modified the test case.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "title": "User can log in with valid credentials",
  "precondition": "User account exists and is active",
  "steps": [
    { "action": "Navigate to /login", "expected": "Login form is displayed" },
    { "action": "Click Submit", "expected": "User is redirected" }
  ],
  "expectedResult": "User is on the dashboard",
  "priority": "HIGH",
  "revision": 3
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `title` | string | Yes | 1–200 characters |
| `precondition` | string | No | Free text |
| `steps` | array | No | Array of `{ action, expected }` objects |
| `expectedResult` | string | No | Free text |
| `priority` | string | Yes | Project-configured priority name (e.g. `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`) |
| `stepFormat` | string | No | `STEPS` (default) or `GHERKIN`. When `GHERKIN`, steps use BDD Given/When/Then keywords prepended to the action field. |
| `revision` | integer | Yes | Current revision number for optimistic locking |

**Response 200**
```json
{ "success": true }
```

**Response 409** — concurrent edit conflict
```json
{ "error": "This test case has been modified by another user. Please refresh and try again." }
```

---

#### `DELETE /api/projects/:projectId/test-cases/:testCaseId`

Permanently delete a test case.

**Auth:** Session + `PROJECT_ADMIN`

**Response 200**
```json
{ "success": true }
```

---

### Clone Test Case

#### `POST /api/projects/:projectId/test-cases/:testCaseId/clone`

Clone a single test case. Creates a new test case with a sequential key (e.g. `TC-0042`), copies the latest version content and all tags. The clone is placed in the same group as the original.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body:** None

**Response 200**
```json
{
  "success": true,
  "newTestCaseId": 99,
  "newKey": "TC-0042"
}
```

---

### Test Case Versions

#### `GET /api/projects/:projectId/test-cases/:testCaseId/versions`

Compare two specific versions of a test case side-by-side.

**Auth:** Session + any project membership

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `v1` | integer | Yes | First version number |
| `v2` | integer | Yes | Second version number (must differ from v1) |

**Response 200**
```json
{
  "v1": {
    "id": 50,
    "versionNo": 1,
    "title": "Old title",
    "precondition": "...",
    "steps": [...],
    "expectedResult": "...",
    "priority": "MEDIUM",
    "updatedBy": "Alice",
    "createdAt": "2025-01-10T00:00:00.000Z"
  },
  "v2": {
    "id": 100,
    "versionNo": 3,
    "title": "New title",
    ...
  }
}
```

**Response 400** — if v1 equals v2, or either is not a number

---

### Test Case Export / Import

#### `GET /api/projects/:projectId/test-cases/export`

Download all test cases for a project as CSV or JSON.

**Auth:** Session + any project membership

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `format` | `csv \| json` | `csv` | Output format |

**Response (CSV)** — `Content-Type: text/csv; charset=utf-8`

Columns: `Key, Title, Priority, Precondition, Steps, Expected Result, Tags, Group`

Steps are JSON-encoded in the CSV cell. Tags are semicolon-separated. A UTF-8 BOM is prepended for Excel compatibility.

**Response (JSON)** — `Content-Type: application/json`
```json
{
  "testCases": [
    {
      "key": "TC-0001",
      "title": "Login test",
      "priority": "HIGH",
      "precondition": "User exists",
      "steps": [{ "order": 1, "action": "...", "expected": "..." }],
      "expectedResult": "...",
      "tags": ["smoke", "regression"],
      "group": "Authentication"
    }
  ]
}
```

---

#### `POST /api/projects/:projectId/test-cases/import`

Import test cases from a CSV or JSON file. Groups and tags are matched by name (case-insensitive). Unrecognised tags are silently ignored (the tag must already exist in the project). Rows with missing titles are skipped.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body:** `multipart/form-data`

| Field | Type | Required | Description |
|---|---|---|---|
| `file` | File | Yes | `.csv` or `.json` file |

**CSV format** — must have a header row with: `Key, Title, Priority, Precondition, Steps, Expected Result, Tags, Group`
The `Steps` column must contain a JSON-encoded array.

**JSON format** — either a root array or `{ "testCases": [...] }`. Each element accepts the same fields as the CSV columns (camelCase or title-case).

**Response 200**
```json
{
  "imported": 5,
  "errors": ["Row 3: Missing title, skipped"],
  "rows": [
    { "row": 1, "status": "success", "title": "Login test", "key": "TC-0042" },
    { "row": 3, "status": "skipped", "title": "", "error": "Missing title" }
  ]
}
```

---

### Bulk Operations

#### `POST /api/projects/:projectId/test-cases/bulk`

Apply an operation to multiple test cases at once (max 200 per request).

**Auth:** Session + `PROJECT_ADMIN | QA | DEV` (delete requires `PROJECT_ADMIN`)

**Request body**
```json
{
  "action": "addTag",
  "testCaseIds": [1, 2, 3],
  "tagId": 5,
  "priority": "HIGH",
  "groupId": 10,
  "userId": "user-abc"
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `action` | enum | Yes | See table below |
| `testCaseIds` | integer[] | Yes | IDs of target test cases |
| `tagId` | integer | Conditional | Required for `addTag`, `removeTag` |
| `priority` | string | Conditional | Required for `setPriority` |
| `groupId` | integer\|null | Conditional | Required for `moveToGroup`; `null` moves to ungrouped |
| `userId` | string | Conditional | Required for `addAssignee`, `removeAssignee` |

**Actions**

| Action | Description | Extra auth |
|---|---|---|
| `addTag` | Add a tag to all selected test cases | QA+ |
| `removeTag` | Remove a tag from all selected test cases | QA+ |
| `setPriority` | Update priority (creates new versions) | QA+ |
| `moveToGroup` | Move test cases to a group (or ungrouped if `groupId` is null) | QA+ |
| `delete` | Permanently delete all selected test cases | PROJECT_ADMIN only |
| `clone` | Clone all selected test cases | QA+ |
| `addAssignee` | Assign a project member to all selected test cases | QA+ |
| `removeAssignee` | Remove an assignee from all selected test cases | QA+ |

**Response 200**
```json
{ "success": true, "affected": 3 }
```

---

### Reorder Test Cases

#### `PUT /api/projects/:projectId/test-cases/reorder`

Update `sortOrder` and/or `groupId` for multiple test cases in one transaction.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "items": [
    { "id": 1, "groupId": 10, "sortOrder": 1000 },
    { "id": 2, "groupId": 10, "sortOrder": 2000 },
    { "id": 3, "groupId": null, "sortOrder": 3000 }
  ]
}
```

`sortOrder` must be a non-negative integer. `groupId` can be `null` for ungrouped.

**Response 200**
```json
{ "success": true }
```

---

### Test Case Lock

Collaborative editing is protected by an optimistic distributed lock (Redis-backed when available, in-memory fallback for single-server deployments). A lock expires automatically after an idle period (the server refreshes it while editing).

#### `GET /api/projects/:projectId/test-cases/:testCaseId/lock`

Check current lock status.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Response 200**
```json
{
  "locked": true,
  "holder": { "userId": "u-1", "userName": "Alice" }
}
```

When `locked` is `false`, `holder` is `null`.

---

#### `POST /api/projects/:projectId/test-cases/:testCaseId/lock`

Acquire the lock before editing.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body:** None

**Response 200** — lock acquired
```json
{ "acquired": true }
```

**Response 409** — lock held by another user
```json
{ "acquired": false, "holder": { "userId": "u-2", "userName": "Bob" } }
```

---

#### `PUT /api/projects/:projectId/test-cases/:testCaseId/lock`

Refresh (extend) the lock TTL while editing is still in progress.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Response 200**
```json
{ "refreshed": true }
```

**Response 409** — lock no longer held by this user
```json
{ "refreshed": false }
```

---

#### `DELETE /api/projects/:projectId/test-cases/:testCaseId/lock`

Release the lock after saving or cancelling.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Response 200**
```json
{ "released": true }
```

---

### Test Case Comments

#### `GET /api/projects/:projectId/test-cases/:testCaseId/comments`

List all comments for a test case (flat list; threads implied by `parentId`).

**Auth:** Session required

**Response 200** — array of comment objects
```json
[
  {
    "id": 1,
    "testCaseId": 10,
    "userId": "u-1",
    "content": "This step needs clarification.",
    "parentId": null,
    "createdAt": "2025-01-15T10:00:00.000Z",
    "updatedAt": "2025-01-15T10:00:00.000Z",
    "userName": "Alice",
    "userEmail": "alice@example.com",
    "userImage": null
  }
]
```

---

#### `POST /api/projects/:projectId/test-cases/:testCaseId/comments`

Post a new comment or reply to an existing comment.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "content": "Needs more detail on step 2.",
  "parentId": null
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `content` | string | Yes | 1–10 000 characters |
| `parentId` | integer\|null | No | ID of a top-level comment to reply to |

**Response 201** — created comment with user info

**Side effects:**
- Sends `COMMENT_ADDED` notification to test case assignees (excluding the comment author)
- Parses `@name` mentions in content and sends `MENTION` notification to matching project members
- If SMTP is configured, also sends email notifications

---

#### `PATCH /api/projects/:projectId/test-cases/:testCaseId/comments/:commentId`

Edit a comment. Only the comment author or a global admin may edit.

**Auth:** Session (author or global admin)

**Request body**
```json
{ "content": "Updated text." }
```

**Response 200** — updated comment

---

#### `DELETE /api/projects/:projectId/test-cases/:testCaseId/comments/:commentId`

Delete a comment. Allowed for: comment author, `PROJECT_ADMIN` members, global admins.

**Auth:** Session (author, PROJECT_ADMIN, or global admin)

**Response 200**
```json
{ "success": true }
```

---

## Test Case Groups

### `GET /api/projects/:projectId/test-case-groups`

List all groups for a project, ordered by `sortOrder`, including each group's test case count.

**Auth:** Session required

**Response 200**
```json
[
  {
    "id": 10,
    "name": "Authentication",
    "sortOrder": 1000,
    "color": "#3b82f6",
    "testCaseCount": 12
  }
]
```

---

### `POST /api/projects/:projectId/test-case-groups`

Create a new test case group.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "name": "Authentication",
  "color": "#3b82f6"
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | Yes | Must be unique within the project |
| `color` | string | No | Valid CSS hex color (`#RGB` or `#RRGGBB`) |

**Response 201** — created group

**Response 409** — name already exists

---

### `PATCH /api/projects/:projectId/test-case-groups/:groupId`

Update group name and/or color.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "name": "New Name",
  "color": "#ef4444"
}
```

**Response 200** — updated group

---

### `DELETE /api/projects/:projectId/test-case-groups/:groupId`

Delete a group. Test cases in the group are moved to ungrouped (via `groupId = NULL` foreign key behavior).

**Auth:** Session + `PROJECT_ADMIN`

**Response 200**
```json
{ "success": true }
```

---

### `PUT /api/projects/:projectId/test-case-groups/reorder`

Update `sortOrder` for multiple groups in one transaction.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "groups": [
    { "id": 10, "sortOrder": 1000 },
    { "id": 11, "sortOrder": 2000 }
  ]
}
```

**Response 200**
```json
{ "success": true }
```

---

## Tags

### `POST /api/projects/:projectId/tags`

Create a new tag in the project. Optionally assign it to a test case in the same request.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "name": "Regression",
  "color": "#ff6b6b",
  "testCaseId": 10
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | Yes | Tag name (1–50 chars, trimmed) |
| `color` | string | Yes | Hex color (`#RGB` or `#RRGGBB`) |
| `testCaseId` | integer | No | If provided, assigns the tag to this test case |

**Response 200** — Tag created (or reused if duplicate name with `testCaseId`)
```json
{
  "tag": { "id": 1, "name": "Regression", "color": "#ff6b6b" },
  "assigned": true
}
```

**Response 400** — Validation error (invalid name or color)

**Response 409** — Tag with same name already exists (when `testCaseId` not provided)

> **Note:** Tag update and delete are managed via the project settings page (form actions at `/projects/:projectId/settings/tags`), not REST API endpoints.

---

## Test Runs

### Test Run CRUD

Test runs are created through a form action at `POST /projects/:projectId/test-runs/new` (SvelteKit form action, not a REST endpoint). After creation the run is at status `CREATED`.

#### `PATCH /api/projects/:projectId/test-runs/:runId`

Update the name and/or environment of a test run. Only allowed while the run is in `CREATED` status.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "name": "Regression Sprint 5",
  "environment": "STAGE"
}
```

| Field | Type | Required | Constraints |
|---|---|---|---|
| `name` | string | No | 1–200 characters |
| `environment` | enum | No | `DEV \| QA \| STAGE \| PROD` |

**Response 200**
```json
{ "success": true }
```

**Response 409** — run is not in `CREATED` status
```json
{ "error": "Only CREATED runs can be edited" }
```

---

#### `DELETE /api/projects/:projectId/test-runs/:runId`

Permanently delete a test run and all its executions (cascade).

**Auth:** Session + `PROJECT_ADMIN`

**Response 200**
```json
{ "success": true }
```

---

### Clone Test Run

#### `POST /api/projects/:projectId/test-runs/:runId/clone`

Clone a test run. The clone uses the latest version of every test case that was in the original run. All execution statuses are reset to `PENDING`.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body** (optional)
```json
{ "name": "Copy of Sprint 5" }
```

If `name` is omitted, the clone is named `"Copy of <original name>"`.

**Response 200**
```json
{ "id": 99 }
```

---

### Retest Test Run

#### `POST /api/projects/:projectId/test-runs/:runId/retest`

Create a new test run containing only the FAIL and BLOCKED executions from the original run. The new run uses the latest version of each test case. All execution statuses are reset to `PENDING`. The new run is linked back to the original via `retestOfRunId`.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body** (optional)
```json
{ "name": "Retest of Sprint 5" }
```

If `name` is omitted, the run is named `"Retest of <original name>"`.

**Response 200**
```json
{ "id": 99 }
```

**Response 400** — no FAIL or BLOCKED executions to retest
```json
{ "error": "No failed or blocked executions to retest" }
```

**Response 404** — original test run not found

---

### Executions

#### `POST /api/projects/:projectId/test-runs/:runId/executions`

Add a single test case to an existing test run. Returns **403** if the test run is `COMPLETED`.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{ "testCaseId": 10 }
```

**Response 200**
```json
{ "executionId": 200, "status": "PENDING" }
```

**Response 403** — test run is `COMPLETED`
**Response 409** — test case is already in the run

---

### Execution Status

#### `PUT /api/projects/:projectId/test-runs/:runId/executions/:executionId/status`

Record the result of an execution. Automatically transitions the run from `CREATED` to `IN_PROGRESS` on the first non-`PENDING` result. Publishes a real-time event (via Redis pub/sub or in-memory bus) so other users viewing the run see the update immediately.

**Duration tracking:** When an execution transitions from `PENDING` to any other status, `started_at` is set automatically. On every status change to a terminal state (`PASS`, `FAIL`, `BLOCKED`, `SKIPPED`), `completed_at` is updated. The difference between these timestamps represents the execution duration.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{ "status": "PASS" }
```

Valid statuses: `PASS | FAIL | BLOCKED | SKIPPED | PENDING`

**Response 200**
```json
{ "success": true, "status": "PASS" }
```

**Response 403** — run is `COMPLETED`

---

### Failure Details

#### `GET /api/projects/:projectId/test-runs/:runId/executions/:executionId/failures`

List all failure details recorded for an execution.

**Auth:** Session + any project membership (`PROJECT_ADMIN | QA | DEV | VIEWER`)

**Response 200**
```json
{
  "failures": [
    {
      "id": 1,
      "errorMessage": "NullPointerException in UserService.login",
      "testMethod": "UserServiceTest#testLogin",
      "failureEnvironment": "QA",
      "stackTrace": "java.lang.NullPointerException\n  at ...",
      "comment": "Intermittent — may be race condition",
      "createdBy": "u-1",
      "createdAt": "2025-01-15T10:00:00.000Z",
      "createdByName": "Alice"
    }
  ]
}
```

---

#### `POST /api/projects/:projectId/test-runs/:runId/executions/:executionId/failures`

Record a failure detail. Also sets the execution status to `FAIL`. Returns **403** if the test run is `COMPLETED`.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "errorMessage": "NullPointerException in UserService.login",
  "testMethod": "UserServiceTest#testLogin",
  "failureEnvironment": "QA",
  "stackTrace": "java.lang.NullPointerException\n  at ...",
  "comment": "Intermittent"
}
```

| Field | Type | Max length |
|---|---|---|
| `errorMessage` | string | 2000 |
| `testMethod` | string | 500 |
| `failureEnvironment` | string | 200 |
| `stackTrace` | string | 10 000 |
| `comment` | string | 2000 |

All fields are optional (but at least one is expected in practice).

**Response 200**
```json
{ "success": true }
```

---

### Test Run Export

#### `GET /api/projects/:projectId/test-runs/:runId/export`

Stream a CSV export of all executions in a single run.

**Auth:** Session + any project membership

**Response** — `Content-Type: text/csv; charset=utf-8`

CSV columns: `Test Case Key, Title, Priority, Version, Status, Executed By, Executed At, Comment, Error Message`

The response is streamed in batches of 100 rows to avoid memory pressure on large runs.

---

#### `GET /api/projects/:projectId/reports/export`

Export executions across multiple runs in a single CSV file (multi-run comparison).

**Auth:** Session + any project membership

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `runs` | string | Yes | Comma-separated run IDs, e.g. `1,2,3` (max 20) |

**Response** — `Content-Type: text/csv; charset=utf-8`, filename `multi_run_export.csv`

CSV columns: `Key, Title, Priority, Run Name, Environment, Status, Executed By, Executed At, Comment, Error Message`

---

### Real-time Events

#### `GET /api/projects/:projectId/test-runs/:runId/events`

Subscribe to real-time updates for a test run using Server-Sent Events (SSE). Backed by Redis pub/sub when available, or an in-memory event bus for single-server deployments. The connection sends a keepalive comment every 30 seconds.

**Auth:** Session + any project membership

**Response** — `Content-Type: text/event-stream`

**Event types received:**

On connect:
```
data: {"type":"connected"}
```

On execution status change:
```
data: {"type":"execution:updated","executionId":200,"status":"PASS","executedBy":"Alice"}
```

The client should close the connection when leaving the run detail page.

---

## Test Suites

Test suites are named, reusable collections of test cases.

### `GET /api/projects/:projectId/test-suites`

List all test suites for a project.

**Auth:** Session + any project membership

**Response 200**
```json
[
  {
    "id": 1,
    "name": "Smoke Suite",
    "description": "Critical path tests",
    "createdBy": "Alice",
    "createdAt": "2025-01-15T10:00:00.000Z",
    "itemCount": 8
  }
]
```

---

### `POST /api/projects/:projectId/test-suites`

Create a test suite. Optionally pre-populate it with test cases.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body**
```json
{
  "name": "Smoke Suite",
  "description": "Critical path tests",
  "testCaseIds": [1, 2, 3]
}
```

| Field | Type | Required | Constraints |
|---|---|---|---|
| `name` | string | Yes | 1–200 characters |
| `description` | string | No | max 1000 characters |
| `testCaseIds` | integer[] | No | IDs must belong to the same project |

**Response 201**
```json
{ "id": 42 }
```

---

### `GET /api/projects/:projectId/test-suites/:suiteId`

Get suite details with its full item list (test cases with title and priority).

**Auth:** Session + any project membership

**Response 200**
```json
{
  "id": 1,
  "name": "Smoke Suite",
  "description": "...",
  "projectId": 1,
  "createdBy": "u-1",
  "createdAt": "2025-01-15T10:00:00.000Z",
  "items": [
    { "id": 5, "testCaseId": 10, "key": "TC-0001", "title": "Login test", "priority": "HIGH" }
  ]
}
```

---

### `PATCH /api/projects/:projectId/test-suites/:suiteId`

Update a suite's name or description.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body**
```json
{ "name": "Renamed Suite", "description": "New description" }
```

**Response 200** — updated suite

---

### `DELETE /api/projects/:projectId/test-suites/:suiteId`

Delete a suite (does not delete test cases).

**Auth:** Session + `PROJECT_ADMIN | QA`

**Response 200**
```json
{ "success": true }
```

---

### `POST /api/projects/:projectId/test-suites/:suiteId/items`

Add test cases to a suite. Duplicates are silently ignored.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body**
```json
{ "testCaseIds": [4, 5, 6] }
```

**Response 200**
```json
{ "success": true }
```

---

### `DELETE /api/projects/:projectId/test-suites/:suiteId/items`

Remove test cases from a suite.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body**
```json
{ "testCaseIds": [4, 5] }
```

**Response 200**
```json
{ "success": true }
```

---

## Reports

### `GET /api/projects/:projectId/reports/export`

See [Test Run Export — multi-run](#get-apiprojectsprojectidreportsexport) above.

### `GET /api/projects/:projectId/reports/trends`

Fetch failure trend and flaky test data for a project.

**Auth:** Project member (any role)

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `limit` | integer | No | Number of recent completed runs (default: 20) |

**Response 200**
```json
{
  "failureTrend": [
    { "runId": 5, "name": "Sprint 3", "createdAt": "...", "totalCount": 20, "passCount": 18, "failCount": 2 }
  ],
  "flakyTests": [
    { "testCaseId": 10, "testCaseKey": "TC-0003", "title": "Login test", "totalExecs": 8, "passCount": 5, "failCount": 3 }
  ]
}
```

---

## Attachments

Attachments can be associated with test cases, test executions, or failure detail records.

Reference types: `TESTCASE | EXECUTION | FAILURE`

### `GET /api/attachments`

List attachments for a specific entity.

**Auth:** Session required

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `referenceType` | enum | Yes | `TESTCASE \| EXECUTION \| FAILURE` |
| `referenceId` | integer | Yes | ID of the referenced entity |

**Response 200** — array of attachment records
```json
[
  {
    "id": 1,
    "referenceType": "TESTCASE",
    "referenceId": 10,
    "fileName": "screenshot.png",
    "contentType": "image/png",
    "objectKey": "TESTCASE/10/2025-01-15T10:00:00.000Z_screenshot.png",
    "fileSize": 204800,
    "uploadedBy": "u-1",
    "uploadedAt": "2025-01-15T10:00:00.000Z"
  }
]
```

---

### `POST /api/attachments`

Upload a file and attach it to an entity.

**Auth:** Session required

**Request body:** `multipart/form-data`

| Field | Type | Required | Description |
|---|---|---|---|
| `file` | File | Yes | Max 10 MB |
| `referenceType` | string | Yes | `TESTCASE \| EXECUTION \| FAILURE` |
| `referenceId` | integer (as string) | Yes | ID of the entity |

**Allowed MIME types:** `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/svg+xml`, `application/pdf`, `text/plain`, `text/csv`, `text/html`, `application/json`, OOXML (`xlsx`, `docx`), `application/zip`, `video/mp4`, `video/webm`

**Response 201** — created attachment record

---

### `GET /api/attachments/:attachmentId`

Download an attachment. The server verifies project membership before serving the file.

**Auth:** Session + project membership (resolved from the attachment's reference)

**Response** — raw file with appropriate `Content-Type` and `Content-Disposition: attachment` headers

---

### `DELETE /api/attachments/:attachmentId`

Delete an attachment (removes from storage and database).

**Auth:** Session required

**Response 204** — no content

---

## Users

### `GET /api/users/search`

Search users by name or email. Used for adding project members or assignees. Requires at least 2 characters.

**Auth:** Session required

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `q` | string | Yes | Min 2 characters |
| `excludeProjectId` | integer | No | Exclude users already in this project |
| `offset` | integer | No | Pagination offset (default 0, max 10 results per page) |

**Response 200**
```json
{
  "data": [
    { "id": "u-1", "name": "Alice Smith", "email": "alice@example.com" }
  ]
}
```

If `q` is shorter than 2 characters, returns `{ "data": [] }`.

---

### `GET /api/users/me/preferences`

Get the authenticated user's preferences (locale, theme, notification settings).

**Auth:** Session required

**Response 200**
```json
{
  "userId": "u-1",
  "locale": "en",
  "theme": "dark",
  "notificationSettings": {
    "enableInApp": true,
    "mutedTypes": ["COMMENT_ADDED"]
  }
}
```

`locale`, `theme`, and `notificationSettings` may be `null` if not set.

---

### `PUT /api/users/me/preferences`

Save or update preferences. Uses upsert semantics — a missing preference row is created automatically.

**Auth:** Session required

**Request body**
```json
{
  "locale": "ko",
  "theme": "system",
  "notificationSettings": {
    "enableInApp": true,
    "mutedTypes": ["TEST_FAILED"]
  }
}
```

| Field | Allowed values |
|---|---|
| `locale` | `en \| ko` |
| `theme` | `light \| dark \| system` |
| `notificationSettings.enableInApp` | `true \| false` |
| `notificationSettings.mutedTypes` | Array of notification type strings |

All fields are optional; omitted fields retain their current value.

**Notification types:** `TEST_RUN_COMPLETED`, `TEST_FAILED`, `COMMENT_ADDED`, `MEMBER_ADDED`, `ASSIGNED`, `USER_PENDING`

**Response 200** — full updated preference record

---

## Admin

These endpoints require the global `admin` role (`user.role === 'admin'`).

### `GET /api/admin/audit-logs`

Query the audit log with filtering and pagination.

**Auth:** Session + global admin

**Query parameters**

| Parameter | Type | Description |
|---|---|---|
| `page` | integer | Default 1 |
| `limit` | integer | Default 50, max 200 |
| `userId` | string | Filter by actor user ID |
| `action` | string | Filter by action string (e.g. `CREATE_PROJECT`) |
| `projectId` | integer | Filter by project |
| `from` | ISO date string | Start of date range |
| `to` | ISO date string | End of date range (inclusive, full day) |

**Response 200**
```json
{
  "data": [
    {
      "id": 1,
      "action": "CREATE_PROJECT",
      "entityType": "PROJECT",
      "entityId": "42",
      "projectId": 42,
      "metadata": { "name": "My Project" },
      "ipAddress": "192.0.2.1",
      "createdAt": "2025-01-15T10:00:00.000Z",
      "userId": "u-1",
      "userName": "Alice",
      "userEmail": "alice@example.com"
    }
  ],
  "meta": {
    "page": 1,
    "limit": 50,
    "total": 120,
    "totalPages": 3
  }
}
```

---

### `POST /api/admin/oidc-providers/discover`

Discover OpenID Connect endpoint URLs from an issuer's `.well-known/openid-configuration`. Implements SSRF protection: only HTTPS URLs are accepted (HTTP allowed for `localhost`), and the resolved IP must not be in a private/reserved range. Results are cached for 5 minutes.

**Auth:** Session + global admin

**Request body**
```json
{ "issuerUrl": "https://accounts.google.com" }
```

**Response 200**
```json
{
  "authorizationUrl": "https://accounts.google.com/o/oauth2/v2/auth",
  "tokenUrl": "https://oauth2.googleapis.com/token",
  "userinfoUrl": "https://openidconnect.googleapis.com/v1/userinfo",
  "jwksUri": "https://www.googleapis.com/oauth2/v3/certs"
}
```

**Response 400** — invalid URL, non-HTTPS, private IP, DNS failure, or discovery fetch error

---

### User Approval (Form Actions on `/admin/users`)

The admin users page provides form actions for approving and rejecting pending users. These are SvelteKit form actions (not REST API endpoints).

| Action | Description |
|---|---|
| `approve` | Sets `user.approved = true`. Requires `userId` in form data. Logs `USER_APPROVED` audit event. |
| `reject` | Deletes the user account. Requires `userId` in form data. Logs `USER_REJECTED` audit event (before deletion). |

Both actions require the global `admin` role. Non-admin users receive `403`.

The user list load function supports a `?pending=true` query parameter to filter only unapproved users.

---

## Notifications

### `GET /api/notifications`

Fetch the authenticated user's notifications with cursor-based pagination.

**Auth:** Session required

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `unreadOnly` | boolean | `false` | Return only unread notifications |
| `limit` | integer | `20` | Max notifications per page (max 100) |
| `cursor` | string | — | ID of the last item from the previous page |

**Response 200**
```json
{
  "items": [
    {
      "id": 5,
      "userId": "u-1",
      "isRead": false,
      "createdAt": "2025-01-15T10:00:00.000Z"
    }
  ],
  "nextCursor": "5",
  "hasMore": true
}
```

To fetch the next page, pass the returned `nextCursor` value as the `cursor` parameter.

---

### `POST /api/notifications/read`

Mark notifications as read. Supports marking all at once or specific IDs.

**Auth:** Session required

**Request body (mark all read)**
```json
{ "all": true }
```

**Request body (mark specific IDs)**
```json
{ "ids": [1, 2, 3] }
```

Only notifications belonging to the authenticated user are affected.

**Response 200**
```json
{ "ok": true }
```

---

## Templates

Test case templates are reusable scaffolds for creating test cases.

### `GET /api/projects/:projectId/templates`

List all templates for a project, ordered by name.

**Auth:** Session + any project membership

**Response 200**
```json
[
  {
    "id": 1,
    "name": "API Test Template",
    "description": "Template for REST API tests",
    "precondition": "API server is running",
    "steps": [
      { "order": 1, "action": "Send request", "expected": "Response code 200" }
    ],
    "priority": "MEDIUM",
    "createdBy": "Alice",
    "createdAt": "2025-01-15T10:00:00.000Z",
    "updatedAt": "2025-01-15T10:00:00.000Z"
  }
]
```

---

### `POST /api/projects/:projectId/templates`

Create a new template.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "name": "API Test Template",
  "description": "Optional description",
  "precondition": "API server is running",
  "steps": [
    { "action": "Send request", "expected": "Response 200" }
  ],
  "priority": "MEDIUM"
}
```

| Field | Type | Required | Constraints |
|---|---|---|---|
| `name` | string | Yes | 1–200 characters |
| `description` | string | No | — |
| `precondition` | string | No | — |
| `steps` | array | No | `{ action, expected }[]` |
| `priority` | string | No | Project-configured priority name (default `MEDIUM`) |

**Response 201**
```json
{ "id": 42 }
```

---

### `GET /api/projects/:projectId/templates/:templateId`

Get a single template by ID.

**Auth:** Session + any project membership

**Response 200** — full template record

---

### `PATCH /api/projects/:projectId/templates/:templateId`

Update template fields. All fields are optional.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body** — same shape as POST, all fields optional

**Response 200**
```json
{ "success": true }
```

---

### `DELETE /api/projects/:projectId/templates/:templateId`

Delete a template.

**Auth:** Session + `PROJECT_ADMIN`

**Response 200**
```json
{ "success": true }
```

---

## Dashboard Layout

Each user's dashboard layout is stored per-project. The layout is a list of widget configurations.

### `GET /api/projects/:projectId/dashboard-layout`

Retrieve the authenticated user's dashboard layout for a project. If the user has no saved layout, the server returns the default layout. The response also reconciles the saved layout with any widgets that have been added or removed from the application since the last save.

**Auth:** Session + any project membership

**Response 200**
```json
{
  "layout": [
    { "id": "stats-overview", "visible": true, "order": 0, "size": "lg" },
    { "id": "recent-runs", "visible": true, "order": 1, "size": "md" },
    { "id": "test-case-distribution", "visible": false, "order": 2, "size": "sm" }
  ]
}
```

Widget config fields:

| Field | Type | Description |
|---|---|---|
| `id` | string | Widget identifier |
| `visible` | boolean | Whether the widget is shown |
| `order` | integer | Render position |
| `size` | `sm \| md \| lg` | Display size |

---

### `PUT /api/projects/:projectId/dashboard-layout`

Save the user's layout. Uses upsert — overwrites any existing layout for this user+project combination.

**Auth:** Session + any project membership

**Request body**
```json
{
  "layout": [
    { "id": "stats-overview", "visible": true, "order": 0, "size": "lg" }
  ]
}
```

All widget `id` values must be recognised by the application. Unknown IDs return `400`.

**Response 200** — the saved layout

---

## API Keys

Project-scoped API keys authenticate automation endpoints without a user session.

### `GET /api/projects/:projectId/api-keys`

List API keys for a project. The key hash is never returned; only the `prefix` (first 12 characters of the key) is shown.

**Auth:** Session + any project membership

**Response 200**
```json
[
  {
    "id": 1,
    "name": "CI Pipeline Key",
    "prefix": "tmk_a1b2c3d4",
    "lastUsedAt": "2025-01-14T08:30:00.000Z",
    "createdBy": "u-1",
    "createdAt": "2025-01-01T00:00:00.000Z"
  }
]
```

---

### `POST /api/projects/:projectId/api-keys`

Create a new API key. The raw key is returned **once** and cannot be retrieved again.

**Auth:** Session + `PROJECT_ADMIN`

**Request body**
```json
{ "name": "CI Pipeline Key" }
```

`name` is required and must not exceed 100 characters.

**Response 201**
```json
{
  "id": 1,
  "name": "CI Pipeline Key",
  "prefix": "tmk_a1b2c3d4",
  "key": "tmk_a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p",
  "createdAt": "2025-01-15T10:00:00.000Z"
}
```

**Store the `key` value immediately.** It cannot be retrieved later.

---

### `DELETE /api/projects/:projectId/api-keys/:keyId`

Revoke and delete an API key.

**Auth:** Session + `PROJECT_ADMIN`

**Response 200**
```json
{ "success": true }
```

---

## Automation

These endpoints are designed for CI/CD pipelines. They use API key authentication (no browser session).

All requests must include:
```
Authorization: Bearer tmk_<your-api-key>
```

### `POST /api/automation/results`

Submit test results from a CI run. The server:
1. Creates a new test run scoped to the API key's project
2. Matches each result's `automationKey` to a test case in the project
3. Creates an execution record for each matched result
4. Records failure details for `FAIL` results that include an `errorMessage`
5. Marks the run as `COMPLETED`

**Auth:** API key

**Request body**
```json
{
  "environment": "QA",
  "runName": "CI Build #42",
  "results": [
    {
      "automationKey": "login_happy_path",
      "status": "PASS",
      "duration": 1230
    },
    {
      "automationKey": "login_wrong_password",
      "status": "FAIL",
      "errorMessage": "Expected 401 but got 200",
      "duration": 450
    }
  ]
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `results` | array | Yes | At least one result |
| `results[].automationKey` | string | Yes | Maps to `testCase.automationKey` in the project |
| `results[].status` | `PASS \| FAIL \| SKIP` | Yes | CI result; `SKIP` maps to `SKIPPED` |
| `results[].errorMessage` | string | No | Stored in failure detail for FAIL results |
| `results[].duration` | integer | No | Duration in ms; stored in failure comment |
| `environment` | enum | No | `DEV \| QA \| STAGE \| PROD` (default `QA`) |
| `runName` | string | No | Defaults to `CI Run YYYY-MM-DD HH:MM`. Not allowed together with `runId` |
| `runId` | integer | No | Record into this existing run of the project instead of creating one (see below) |

**Response 200**
```json
{
  "runId": 55,
  "matched": 2,
  "unmatched": ["unknown_key"],
  "results": [
    { "automationKey": "login_happy_path", "status": "PASS", "testCaseId": 10 },
    { "automationKey": "unknown_key", "status": "FAIL", "testCaseId": null }
  ]
}
```

`unmatched` contains automation keys for which no test case was found in the project.

#### Recording into an existing run

With `runId`, no run is created. Each result updates the executions the run already has for that test case (one per data set, when the case has data sets): status, time, and the failure detail of a `FAIL` with an `errorMessage`. The run is not completed and the project is not notified, since people are still working in it; the first result moves a run that was only `CREATED` to `IN_PROGRESS`, and open run pages update live.

```json
{ "runId": 55, "results": [{ "automationKey": "login_happy_path", "status": "PASS" }] }
```

The response has the same shape, plus `notInRun`: automation keys whose test case exists in the project but is not part of the run. They change nothing (add the case to the run first). `results` lists only the results that were recorded.

| Status | When |
|---|---|
| `404` | The run does not exist in the key's project |
| `409` | The run is `COMPLETED` |
| `400` | `runId` is not a positive integer, or `runName` is sent with it |

---

### Command-line upload

`scripts/testmini-exec.mjs` posts a results file to `POST /api/automation/results`, so a CI job needs no `curl` and JSON building of its own. It needs Node 24 and nothing else.

```bash
export TESTMINI_URL=https://qa.example.com
export TESTMINI_API_KEY=tmk_<your-api-key>   # prefer the variable: arguments show up in process lists

node scripts/testmini-exec.mjs --file results.json --name "CI Build #42" --env QA
some-test-runner --json | node scripts/testmini-exec.mjs --file -
```

`results.json` is an array of results, or `{ "results": [...] }`, in the shape of the request body above. The script checks the shape before it sends anything. It also measures the request: the server refuses a body over 1 MiB (`413`) whatever the entry count (up to 10,000), and a result with a long `errorMessage` gets there fast, so the script stops with a message to split the file instead of sending it. Each upload creates its own run.

| Option | Description |
|---|---|
| `--file <path or ->` | Results file; `-` reads stdin (required) |
| `--url`, `--key` | Address and API key, instead of `TESTMINI_URL` and `TESTMINI_API_KEY` |
| `--name`, `--env` | Run name and environment |
| `--run <id>` | Record into this existing run instead of creating one |
| `--strict` | Exit `2` when a result matched no test case |

Exit codes: `0` sent, `1` failed (arguments, file, network or a non-2xx answer; the key is never printed), `2` sent, but `--strict` found unmatched keys. The run is created even when keys are unmatched.

Without `--run` it creates a new run each time. With `--run 55` the results go into that existing, still open run instead (see "Recording into an existing run" above); `--name` cannot be combined with it, and `--strict` also exits `2` when a case is not part of the run.

---

### `POST /api/automation/webhook`

Receive CI/CD build pipeline notifications from GitHub or GitLab. The server parses platform-specific payloads, logs build metadata, and acknowledges the webhook.

**Auth:** API key

**Headers (platform detection)**

| Header | Value |
|---|---|
| `X-GitHub-Event` | `workflow_run`, `ping` |
| `X-Gitlab-Event` | `Pipeline Hook` |

**GitHub workflow_run example body** (subset)
```json
{
  "action": "completed",
  "workflow_run": {
    "id": 1234567,
    "name": "CI",
    "head_branch": "main",
    "head_sha": "abc123def456",
    "status": "completed",
    "conclusion": "success",
    "html_url": "https://github.com/org/repo/actions/runs/1234567"
  },
  "repository": { "full_name": "org/repo" }
}
```

**GitLab Pipeline Hook example body** (subset)
```json
{
  "object_kind": "pipeline",
  "object_attributes": {
    "id": 42,
    "ref": "main",
    "sha": "abc123",
    "status": "success",
    "url": "https://gitlab.com/org/repo/-/pipelines/42"
  },
  "project": {
    "path_with_namespace": "org/repo",
    "web_url": "https://gitlab.com/org/repo"
  }
}
```

**Response 200**
```json
{
  "received": true,
  "message": "GitHub workflow \"CI\" completed with status: success",
  "meta": {
    "platform": "github",
    "repo": "org/repo",
    "branch": "main",
    "commitSha": "abc123de",
    "buildStatus": "success",
    "isCompleted": true
  }
}
```

Unknown platforms return `{ "received": true, "message": "Webhook received. Use X-GitHub-Event or X-Gitlab-Event header for platform detection." }`.

---

## Priority Configuration

Priorities are configurable per project. Each project has its own set of priority levels with custom names, colors, and display order. Default priorities (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`) are seeded when a project is created.

Priority configuration is managed through the project settings UI at `/projects/:projectId/settings/priorities` (form actions, not REST API). The `priority_config` table stores priority definitions per project.

**Schema:** `priority_config`

| Column | Type | Description |
|---|---|---|
| `id` | serial | Primary key |
| `projectId` | integer | FK to `project` |
| `name` | varchar(30) | Priority name (unique within project) |
| `color` | varchar(7) | Hex color (e.g. `#ef4444`) |
| `position` | integer | Display order (0-based) |
| `isDefault` | boolean | Whether this is the default priority for new test cases |
| `createdBy` | varchar | FK to `user` |
| `createdAt` | timestamp | — |

**Form actions** (on `/projects/:projectId/settings/priorities`):

| Action | Description | Auth |
|---|---|---|
| `create` | Add a new priority level | PROJECT_ADMIN, QA, DEV |
| `update` | Edit name/color/default; propagates name changes to test_case_version and test_case_template | PROJECT_ADMIN, QA, DEV |
| `delete` | Remove a priority level | PROJECT_ADMIN, QA, DEV |
| `reorder` | Reorder priority display positions | PROJECT_ADMIN, QA, DEV |

Priority values in test cases and templates are stored as plain text strings that reference priority names from this configuration.

---

## Environment Configuration

Environments are configurable per project. Each project has its own set of environments with custom names, colors, and display order. Default environments (`DEV`, `QA`, `STAGE`, `PROD`) are seeded when a project is created.

Environment configuration is managed through the project settings UI at `/projects/:projectId/settings/environments` (form actions, not REST API). The `environment_config` table stores environment definitions per project.

**Schema:** `environment_config`

| Column | Type | Description |
|---|---|---|
| `id` | serial | Primary key |
| `projectId` | integer | FK to `project` |
| `name` | varchar(30) | Environment name (unique within project) |
| `color` | varchar(7) | Hex color (e.g. `#3b82f6`) |
| `position` | integer | Display order (0-based) |
| `isDefault` | boolean | Whether this is the default environment for new test runs |
| `baseUrl` | text (nullable) | Base URL of the test environment (e.g. `https://qa.example.com`) |
| `credentials` | text (nullable) | Login credentials or account info for QA testers |
| `memo` | text (nullable) | Additional notes (e.g. VPN required, data reset schedule) |
| `createdBy` | varchar | FK to `user` |
| `createdAt` | timestamp | — |

**Form actions** (on `/projects/:projectId/settings/environments`):

| Action | Description | Auth |
|---|---|---|
| `create` | Add a new environment (with optional detail fields: baseUrl, credentials, memo) | PROJECT_ADMIN, QA, DEV |
| `update` | Edit name/color/default/details; propagates name changes to `test_run.environment` | PROJECT_ADMIN, QA, DEV |
| `delete` | Remove an environment | PROJECT_ADMIN, QA, DEV |
| `reorder` | Reorder environment display positions | PROJECT_ADMIN, QA, DEV |

Environment values in test runs are stored as plain text strings that reference environment names from this configuration. The automation API (`POST /api/automation/results`) also accepts any string as the environment value.

**Viewing environment details:** When an environment has detail fields (baseUrl, credentials, memo), the environment badge on the test run detail page becomes clickable and shows a popover with the configured information. On the test cases page, test run column headers also show a clickable info icon (ℹ) when environment details exist — clicking it opens a popover with the same information. This allows QA testers to quickly access login credentials and URLs without navigating to the settings page.

---

## Test Plans

Test plans are a planning layer above test runs. A plan groups test cases for a particular milestone or release cycle, and can generate one or more test runs when ready for execution.

### Schema

**`test_plan` table:**

| Column | Type | Notes |
|--------|------|-------|
| `id` | serial PK | |
| `project_id` | integer FK → project | cascade delete |
| `name` | text | required |
| `description` | text | optional |
| `status` | enum | `DRAFT`, `IN_REVIEW`, `APPROVED`, `ACTIVE`, `COMPLETED`, `ARCHIVED` (default: `DRAFT`) |
| `milestone` | text | optional label |
| `start_date` | timestamp | optional |
| `end_date` | timestamp | optional |
| `created_by` | text FK → user | |
| `created_at` | timestamp | |
| `updated_at` | timestamp | auto-updated |

**`test_plan_test_case` table:**

| Column | Type | Notes |
|--------|------|-------|
| `id` | serial PK | |
| `test_plan_id` | integer FK → test_plan | cascade delete |
| `test_case_id` | integer FK → test_case | cascade delete |
| `position` | integer | ordering within plan (default: 0) |
| `added_at` | timestamp | |

Unique constraint on `(test_plan_id, test_case_id)`.

**`test_run.test_plan_id`** — nullable FK to `test_plan` (set null on delete). Links a run back to the plan that created it.

### Status Lifecycle

```
DRAFT → IN_REVIEW → APPROVED → ACTIVE → COMPLETED
                                          ↑
Any state ──────────────────────────→ ARCHIVED
```

### List Test Plans

`GET /api/projects/:projectId/test-plans`

**Auth:** Any project member (via `withProjectAccess`)

**Query parameters:**

| Param | Type | Description |
|-------|------|-------------|
| `status` | string | Optional. Filter by plan status. Valid values: `DRAFT`, `IN_REVIEW`, `APPROVED`, `ACTIVE`, `COMPLETED`, `ARCHIVED` |

**Response 200:**
```json
[
  {
    "id": 1,
    "name": "Sprint 12 Plan",
    "description": "Regression for v2.5 release",
    "status": "ACTIVE",
    "milestone": "v2.5",
    "startDate": "2026-03-01T00:00:00.000Z",
    "endDate": "2026-03-15T00:00:00.000Z",
    "createdBy": "John Doe",
    "createdAt": "2026-03-01T10:00:00.000Z",
    "itemCount": 15,
    "runCount": 2
  }
]
```

### Create Test Plan

`POST /api/projects/:projectId/test-plans`

**Auth:** PROJECT_ADMIN, QA, DEV (via `withProjectRole`)

**Request body:**
```json
{
  "name": "Sprint 12 Plan",
  "description": "Optional description",
  "milestone": "v2.5",
  "startDate": "2026-03-01",
  "endDate": "2026-03-15",
  "testCaseIds": [1, 2, 3]
}
```

Required: `name`, `testCaseIds` (can be empty array). Optional: `description`, `milestone`, `startDate`, `endDate`.

**Response 201:**
```json
{ "id": 1 }
```

### Get Test Plan Detail

`GET /api/projects/:projectId/test-plans/:planId`

**Auth:** Any project member (via `withProjectAccess`)

**Response 200:**
```json
{
  "id": 1,
  "projectId": 5,
  "name": "Sprint 12 Plan",
  "description": "...",
  "status": "ACTIVE",
  "milestone": "v2.5",
  "startDate": "2026-03-01T00:00:00.000Z",
  "endDate": "2026-03-15T00:00:00.000Z",
  "createdBy": "abc123",
  "createdByName": "John Doe",
  "createdAt": "2026-03-01T10:00:00.000Z",
  "updatedAt": "2026-03-05T14:00:00.000Z",
  "items": [
    {
      "id": 1,
      "testCaseId": 10,
      "key": "TC-10",
      "title": "Login test",
      "priority": "HIGH",
      "position": 0
    }
  ],
  "runs": [
    {
      "id": 3,
      "name": "Sprint 12 Run 1",
      "status": "IN_PROGRESS",
      "environment": "QA",
      "createdAt": "2026-03-06T09:00:00.000Z"
    }
  ]
}
```

### Update Test Plan

`PATCH /api/projects/:projectId/test-plans/:planId`

**Auth:** PROJECT_ADMIN, QA, DEV (via `withProjectRole`)

**Request body (all fields optional):**
```json
{
  "name": "Updated name",
  "description": "Updated description",
  "status": "APPROVED",
  "milestone": "v2.6",
  "startDate": "2026-03-10",
  "endDate": "2026-03-20"
}
```

**Response 200:** Updated plan object.

### Delete Test Plan

`DELETE /api/projects/:projectId/test-plans/:planId`

**Auth:** PROJECT_ADMIN (via `withProjectRole`)

**Response 200:**
```json
{ "success": true }
```

Linked `test_plan_test_case` rows are cascade-deleted. Linked `test_run.test_plan_id` is set to null.

### Add Test Cases to Plan

`POST /api/projects/:projectId/test-plans/:planId/items`

**Auth:** PROJECT_ADMIN, QA, DEV (via `withProjectRole`)

**Request body:**
```json
{
  "testCaseIds": [4, 5, 6]
}
```

Duplicate test cases are silently skipped. All test case IDs must belong to the same project.

**Response 200:**
```json
{ "success": true }
```

### Remove Test Cases from Plan

`DELETE /api/projects/:projectId/test-plans/:planId/items`

**Auth:** PROJECT_ADMIN, QA, DEV (via `withProjectRole`)

**Request body:**
```json
{
  "testCaseIds": [4, 5]
}
```

**Response 200:**
```json
{ "success": true }
```

### Create Test Run from Plan

`POST /api/projects/:projectId/test-plans/:planId/create-run`

**Auth:** PROJECT_ADMIN, QA, DEV (via `withProjectRole`)

Creates a new test run containing all test cases currently in the plan. Parameterized test cases are automatically expanded (one execution per data set row). The created run's `testPlanId` links back to the plan.

**Request body:**
```json
{
  "name": "Sprint 12 Run 1",
  "environment": "QA"
}
```

**Response 201:**
```json
{ "runId": 42 }
```

**Errors:**
- `400` — Plan has no test cases
- `404` — Plan not found

---

## MCP Server

TestMini exposes a [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) endpoint so that AI assistants (Claude, Cursor, etc.) can interact with project data programmatically.

### Endpoint

`GET|POST|DELETE /api/mcp`

Authentication: Bearer API key (same as automation API).

### Transport

Uses the MCP Streamable HTTP transport (`WebStandardStreamableHTTPServerTransport`). Stateful sessions are managed via `mcp-session-id` header.

### Resources (11)

| Resource | URI | Description |
|----------|-----|-------------|
| `test-cases` | `test-cases://list` | All test cases with latest version title, priority, key |
| `test-runs` | `test-runs://list` | Recent test runs (last 50) with status |
| `summary` | `reports://summary` | Total test case count + recent 5 runs |
| `project` | `projects://current` | Current project info with counts, members, environments, priorities |
| `tags` | `tags://list` | All project tags with colors |
| `test-suites` | `test-suites://list` | All test suites |
| `test-plans` | `test-plans://list` | All test plans with status and milestone |
| `templates` | `templates://list` | All test case templates |
| `requirements` | `requirements://list` | All requirements |
| `custom-fields` | `custom-fields://list` | All custom field definitions |
| `exploratory-sessions` | `exploratory-sessions://list` | Recent exploratory sessions (last 50) |

### Tools (114)

#### Test Cases (Core)

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-test-cases` | `limit?`, `groupId?` | List all test cases with key, title, priority |
| `search-test-cases` | `query`, `limit?` | Full-text search across test cases |
| `get-test-case` | `id?`, `key?` | Get test case detail with version and tags |
| `create-test-case` | `title`, `priority?`, `precondition?`, `steps?`, `expectedResult?` | Create a new test case |
| `update-test-case` | `id?`, `key?`, `title?`, `priority?`, `precondition?`, `steps?`, `expectedResult?` | Update test case (creates new version) |
| `delete-test-case` | `id?`, `key?` | Delete a test case by ID or key |
| `clone-test-case` | `id?`, `key?` | Clone (duplicate) a test case with tags |
| `get-test-case-versions` | `id?`, `key?` | Get version history of a test case |
| `batch-create-test-cases` | `testCases[]`, `groupId?`, `tagIds?`, `requirementId?` | Bulk-create TCs with group/tag/requirement in one call |
| `move-test-case-to-group` | `testCaseId`, `groupId` (nullable) | Move TC to a group or ungroup |
| `assign-test-case` | `testCaseId`, `userId` | Assign a user to a test case |
| `unassign-test-case` | `testCaseId`, `userId` | Remove user assignment |
| `update-test-case-risk` | `testCaseId`, `riskImpact?`, `riskLikelihood?` | Set risk assessment (auto-calculates risk level) |
| `update-approval-status` | `testCaseId`, `toStatus`, `comment?` | Update approval status (DRAFT/IN_REVIEW/APPROVED/REJECTED) |

#### Test Runs & Executions

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-test-runs` | `status?`, `limit?` | List all test runs for the project |
| `get-test-run` | `runId` | Get test run with execution status counts |
| `create-test-run` | `name`, `environment`, `testCaseIds?` | Create test run with selected or all test cases |
| `complete-test-run` | `runId` | Complete a test run (set status to COMPLETED) |
| `update-execution-status` | `runId`, `executionId`, `status` | Update single execution status |
| `bulk-update-execution-status` | `runId`, `updates[]` | Batch update multiple execution statuses |
| `get-failures` | `runId` | Get failure details (error messages, stack traces) |
| `record-failure-detail` | `runId`, `executionId`, `errorMessage?`, `stackTrace?`, `failureEnvironment?`, `comment?` | Record failure details for execution |
| `export-run-results` | `runId` | Export test run results as structured JSON |
| `update-test-run` | `runId`, `name?`, `environment?` | Update run name or environment |
| `delete-test-run` | `runId` | Delete a test run and all executions |

#### Tags

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-tags` | (none) | List all tags for the project |
| `create-tag` | `name`, `color?` | Create a new tag |
| `delete-tag` | `tagId` | Delete a tag by ID |
| `add-tag-to-test-case` | `testCaseId`, `tagId` | Add a tag to a test case |
| `remove-tag-from-test-case` | `testCaseId`, `tagId` | Remove a tag from a test case |
| `update-tag` | `tagId`, `name?`, `color?` | Update tag name or color |

#### Groups

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-groups` | (none) | List test case groups/sections |
| `create-group` | `name`, `color?` | Create a test case group |
| `delete-group` | `groupId` | Delete a group (unassigns test cases) |
| `update-group` | `groupId`, `name?`, `color?` | Update group name or color |

#### Test Suites

| Tool | Parameters | Description |
|------|-----------|-------------|
| `get-test-suite` | `suiteId` | Get suite detail with test cases |
| `create-test-suite` | `name`, `description?` | Create a new test suite |
| `add-suite-items` | `suiteId`, `testCaseIds` | Add test cases to a suite |
| `remove-suite-items` | `suiteId`, `testCaseIds` | Remove test cases from a suite |
| `update-test-suite` | `suiteId`, `name?`, `description?` | Update suite name or description |
| `delete-test-suite` | `suiteId` | Delete a test suite |

#### Test Plans

| Tool | Parameters | Description |
|------|-----------|-------------|
| `get-test-plan` | `planId` | Get plan detail with test cases |
| `create-test-plan` | `name`, `description?`, `milestone?`, `startDate?`, `endDate?` | Create a new test plan |
| `update-test-plan` | `planId`, `name?`, `description?`, `status?`, `milestone?`, `startDate?`, `endDate?` | Update plan properties and status |
| `add-plan-items` | `planId`, `testCaseIds` | Add test cases to a plan |
| `remove-plan-items` | `planId`, `testCaseIds` | Remove test cases from a plan |
| `create-run-from-plan` | `planId`, `environment`, `runName?` | Generate a test run from a plan |
| `list-plan-signoffs` | `planId` | List signoff decisions for a plan |
| `delete-test-plan` | `planId` | Delete a test plan |
| `list-test-plans` | (none) | List all test plans |

#### Templates

| Tool | Parameters | Description |
|------|-----------|-------------|
| `get-template` | `templateId` | Get template detail |
| `create-template` | `name`, `description?`, `priority?`, `precondition?`, `steps?` | Create a new template |
| `create-test-case-from-template` | `templateId`, `title` | Create a test case from a template |
| `update-template` | `templateId`, `name?`, `description?`, `priority?`, `precondition?`, `steps?` | Update a template |
| `delete-template` | `templateId` | Delete a template |

#### Requirements & Traceability

| Tool | Parameters | Description |
|------|-----------|-------------|
| `create-requirement` | `title`, `externalId?`, `description?`, `source?` | Create a new requirement |
| `link-requirement-test-case` | `requirementId`, `testCaseId` | Link requirement to test case |
| `get-traceability-matrix` | (none) | Get coverage matrix with summary stats |
| `update-requirement` | `requirementId`, `title?`, `description?`, `externalId?`, `source?` | Update a requirement |
| `delete-requirement` | `requirementId` | Delete a requirement |
| `unlink-requirement-test-case` | `requirementId`, `testCaseId` | Remove requirement-TC link |

#### Issue Links

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-issue-links` | `testCaseId?`, `executionId?` | List issue links (filter by test case/execution) |
| `create-issue-link` | `externalUrl`, `provider`, `externalKey?`, `title?`, `testCaseId?`, `executionId?` | Link an external issue |
| `delete-issue-link` | `linkId` | Delete an issue link |

#### Exploratory Sessions

| Tool | Parameters | Description |
|------|-----------|-------------|
| `create-exploratory-session` | `title`, `charter?`, `environment?`, `tags?` | Start a new session |
| `get-exploratory-session` | `sessionId` | Get session detail with notes |
| `update-exploratory-session` | `sessionId`, `status?`, `summary?` | Pause/resume/complete session |
| `add-session-note` | `sessionId`, `content`, `noteType?`, `timestamp?` | Add note (NOTE/BUG/QUESTION/IDEA) |
| `list-exploratory-sessions` | `status?`, `limit?` | List exploratory sessions |
| `delete-exploratory-session` | `sessionId` | Delete a session and its notes |

#### Comments

| Tool | Parameters | Description |
|------|-----------|-------------|
| `add-test-case-comment` | `testCaseId`, `content` | Comment on a test case |
| `list-test-case-comments` | `testCaseId` | List test case comments |
| `add-execution-comment` | `runId`, `executionId`, `content` | Comment on a test execution |
| `update-test-case-comment` | `testCaseId`, `commentId`, `content` | Update a comment |
| `delete-test-case-comment` | `testCaseId`, `commentId` | Delete a comment |
| `list-execution-comments` | `runId`, `executionId` | List comments on an execution |

#### Environments

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-environments` | (none) | List all environments for the project |
| `create-environment` | `name`, `color?`, `isDefault?`, `baseUrl?`, `memo?` | Create a new environment |
| `delete-environment` | `environmentId` | Delete an environment |
| `update-environment` | `environmentId`, `name?`, `color?`, `isDefault?`, `baseUrl?`, `memo?` | Update an environment |

#### Modules

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-modules` | (none) | List all modules for the project |
| `create-module` | `name`, `description?`, `parentModuleId?` | Create a module (supports nesting) |
| `delete-module` | `moduleId` | Delete a module |
| `get-module-coverage` | (none) | Get test case count per module |
| `update-module` | `moduleId`, `name?`, `description?` | Update module name/description |
| `add-module-test-cases` | `moduleId`, `testCaseIds` | Add TCs to a module |
| `remove-module-test-cases` | `moduleId`, `testCaseIds` | Remove TCs from a module |

#### Releases

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-releases` | (none) | List all releases |
| `create-release` | `name`, `version?`, `description?`, `releaseDate?` | Create a release |
| `update-release` | `releaseId`, `name?`, `version?`, `description?`, `status?`, `releaseDate?` | Update release properties/status |
| `delete-release` | `releaseId` | Delete a release |

#### Test Cycles

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-test-cycles` | (none) | List all test cycles |
| `create-test-cycle` | `name`, `startDate?`, `endDate?` | Create a test cycle (auto-increments number) |
| `delete-test-cycle` | `testCycleId` | Delete a test cycle |
| `update-test-cycle` | `testCycleId`, `name?`, `status?`, `startDate?`, `endDate?` | Update a test cycle |

#### Reports & Analytics

| Tool | Parameters | Description |
|------|-----------|-------------|
| `get-project-stats` | (none) | Project statistics (case/run counts, execution breakdown, pass rate) |
| `get-trends` | `limit?` | Pass rate trend from recent completed runs |
| `get-risk-matrix` | (none) | Risk assessment matrix by impact/likelihood |

#### Shared Datasets

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-shared-datasets` | (none) | List all shared datasets |
| `create-shared-dataset` | `name`, `parameters`, `rows?` | Create a shared dataset |
| `delete-shared-dataset` | `datasetId` | Delete a shared dataset |
| `update-shared-dataset` | `datasetId`, `name?`, `parameters?`, `rows?` | Update a shared dataset |

#### Settings & Configuration

| Tool | Parameters | Description |
|------|-----------|-------------|
| `list-webhooks` | (none) | List all webhooks |
| `create-webhook` | `name`, `url`, `events?`, `secret?` | Create a webhook |
| `delete-webhook` | `webhookId` | Delete a webhook |
| `update-webhook` | `webhookId`, `name?`, `url?`, `events?`, `enabled?` | Update a webhook |
| `list-custom-fields` | (none) | List all custom fields |
| `create-custom-field` | `name`, `fieldType`, `options?`, `required?` | Create a custom field |
| `delete-custom-field` | `fieldId` | Delete a custom field |
| `list-saved-filters` | (none) | List all saved filters |
| `create-saved-filter` | `name`, `filterType?`, `filters` | Create a saved filter |
| `delete-saved-filter` | `filterId` | Delete a saved filter |
| `list-notifications` | `unreadOnly?`, `limit?` | List project notifications |
| `list-audit-logs` | `limit?`, `action?` | List project audit logs |

### Resource: `projects://current` Response

```json
{
  "id": 1,
  "name": "My Project",
  "description": "Project description",
  "active": true,
  "createdAt": "2025-01-01T00:00:00.000Z",
  "counts": {
    "testCases": 25,
    "testRuns": 10,
    "testSuites": 3,
    "testPlans": 2,
    "members": 4
  },
  "members": [
    { "userId": "user-1", "role": "PROJECT_ADMIN" }
  ],
  "environments": [
    { "name": "DEV", "color": "#22c55e" }
  ],
  "priorities": [
    { "name": "HIGH", "color": "#ef4444" }
  ]
}
```

### MCP Client Configuration

**Claude Code (CLI):**

```bash
claude mcp add testmini --transport http https://your-instance.example.com/api/mcp \
  -H "Authorization: Bearer tmk_your_api_key"
```

**Cursor / Windsurf (JSON config):**

Add to `.cursor/mcp.json` or `.windsurf/mcp.json`:

```json
{
  "mcpServers": {
    "testmini": {
      "url": "https://your-instance.example.com/api/mcp",
      "headers": {
        "Authorization": "Bearer tmk_your_api_key"
      }
    }
  }
}
```

> Tip: When generating an API key in Settings > API Keys, the MCP connection command is shown with a copy button for each supported agent.

---

## Webhooks

Per-project outgoing webhook configuration. Webhooks are triggered automatically when notification events occur (test run completed, test failed, comment added, member added, assigned). Requires `PROJECT_ADMIN` role for create/update/delete.

### List webhooks

```
GET /api/projects/:projectId/webhooks
```

**Response:** `200 OK`

```json
[
  {
    "id": 1,
    "name": "Slack #testing",
    "url": "https://hooks.slack.com/services/...",
    "events": ["TEST_RUN_COMPLETED", "TEST_FAILED"],
    "enabled": true,
    "createdAt": "2025-03-08T..."
  }
]
```

### Create webhook

```
POST /api/projects/:projectId/webhooks
```

**Body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Display name (max 100 chars) |
| `url` | string | Yes | HTTP/HTTPS endpoint URL |
| `secret` | string | No | HMAC-SHA256 signing secret |
| `events` | string[] | No | Event filter (empty = all events) |

Valid events: `TEST_RUN_COMPLETED`, `TEST_FAILED`, `COMMENT_ADDED`, `MEMBER_ADDED`, `ASSIGNED`

**Response:** `201 Created`

### Update webhook

```
PATCH /api/projects/:projectId/webhooks/:webhookId
```

**Body:** Any subset of `name`, `url`, `secret`, `events`, `enabled`.

**Response:** `200 OK`

### Delete webhook

```
DELETE /api/projects/:projectId/webhooks/:webhookId
```

**Response:** `200 OK` `{ "success": true }`

### Test webhook

```
POST /api/projects/:projectId/webhooks/:webhookId/test
```

Sends a test payload to the webhook URL.

**Response:** `200 OK` `{ "success": true }`

### Webhook delivery logs

```
GET /api/projects/:projectId/webhooks/:webhookId/logs
```

Returns recent delivery logs for a specific webhook. Requires `PROJECT_ADMIN` role.

**Query parameters:**

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `limit` | `number` | `20` | Number of logs to return (max 100) |

**Response:** `200 OK`

```json
[
  {
    "id": 1,
    "event": "TEST_RUN_COMPLETED",
    "statusCode": 200,
    "success": true,
    "errorMessage": null,
    "attempt": 1,
    "duration": 342,
    "createdAt": "2026-03-10T02:00:05.000Z"
  }
]
```

| Field | Type | Description |
|-------|------|-------------|
| `id` | `number` | Delivery log ID |
| `event` | `string` | Event type that triggered the delivery |
| `statusCode` | `number \| null` | HTTP status code from the target URL |
| `success` | `boolean` | Whether the delivery was successful |
| `errorMessage` | `string \| null` | Error message if delivery failed |
| `attempt` | `number` | Delivery attempt number |
| `duration` | `number \| null` | Request duration in milliseconds |
| `createdAt` | `string` | ISO 8601 timestamp |

### Webhook payload format

All webhook deliveries use `POST` with `Content-Type: application/json`:

```json
{
  "event": "TEST_RUN_COMPLETED",
  "projectId": 1,
  "timestamp": "2025-03-08T12:00:00.000Z",
  "data": {
    "title": "Test run completed",
    "message": "\"Sprint 1\" has been completed",
    "link": "/projects/1/test-runs/42"
  }
}
```

If a signing secret is configured, the request includes an `X-Webhook-Signature` header with `sha256=<hex>` (HMAC-SHA256 of the raw JSON body).

---

## Issue Tracker

Per-project external issue tracker configuration. Supports Jira, GitHub Issues, GitLab Issues, Gitea Issues, and custom webhook providers.

### `GET /api/projects/:projectId/issue-tracker`

Returns the issue tracker configuration for the project, or `null` if not configured.

**Auth:** Any project member

**Response:** `200 OK`

```json
{
  "id": 1,
  "provider": "JIRA",
  "baseUrl": "https://company.atlassian.net",
  "projectKey": "PROJ",
  "customTemplate": null,
  "enabled": true,
  "hasApiToken": true,
  "hasWebhookSecret": false,
  "createdAt": "2025-03-08T00:00:00.000Z"
}
```

> Note: The raw `apiToken` and `webhookSecret` are never returned. Only `hasApiToken` / `hasWebhookSecret` (boolean) indicate whether values are stored.

### `POST /api/projects/:projectId/issue-tracker`

Creates or updates the issue tracker configuration. If a config already exists for the project, it is updated (upsert).

**Auth:** `PROJECT_ADMIN`

**Body:**

| Field | Type | Required | Notes |
|---|---|---|---|
| `provider` | `string` | Yes | One of: `JIRA`, `GITHUB`, `GITLAB`, `GITEA`, `CUSTOM` |
| `baseUrl` | `string` | Yes | Must be a valid `http` or `https` URL |
| `apiToken` | `string` | No | Stored securely. Omit to keep existing token on update |
| `projectKey` | `string` | No | Jira project key, GitHub/Gitea `owner/repo`, or GitLab project ID |
| `customTemplate` | `object` | No | Custom provider template (e.g., `{ "headers": {...} }`) |
| `enabled` | `boolean` | No | Default `true` |
| `webhookSecret` | `string` | No | Secret for verifying inbound issue webhooks. Omit to keep existing |

**Response:** `201 Created` (new) or `200 OK` (update) — same shape as GET

### `DELETE /api/projects/:projectId/issue-tracker`

Removes the issue tracker configuration.

**Auth:** `PROJECT_ADMIN`

**Response:** `200 OK` `{ "success": true }`

### `POST /api/projects/:projectId/issue-tracker/test`

Tests connectivity to the configured issue tracker.

**Auth:** `PROJECT_ADMIN`

**Response:** `200 OK`

```json
{ "ok": true, "message": "Connected as Test User" }
```

Returns `404` if no tracker is configured. Returns `{ "ok": false, "message": "..." }` if the tracker is disabled or the connection fails.

---

## Issue Links

Link test cases or test executions to external issues (Jira tickets, GitHub issues, etc.).

### `GET /api/projects/:projectId/issue-links`

Lists issue links for the project, optionally filtered by test case or execution.

**Auth:** Any project member

**Query params:**

| Param | Type | Description |
|---|---|---|
| `testCaseId` | `number` | Filter by test case ID |
| `testExecutionId` | `number` | Filter by test execution ID |

**Response:** `200 OK`

```json
[
  {
    "id": 1,
    "testCaseId": 10,
    "testExecutionId": null,
    "externalUrl": "https://company.atlassian.net/browse/PROJ-123",
    "externalKey": "PROJ-123",
    "title": "Login bug",
    "status": null,
    "provider": "JIRA",
    "createdAt": "2025-03-08T00:00:00.000Z"
  }
]
```

### `POST /api/projects/:projectId/issue-links`

Manually links an external issue URL to a test case or execution.

**Auth:** `PROJECT_ADMIN`, `QA`, or `DEV`

**Body:**

| Field | Type | Required | Notes |
|---|---|---|---|
| `testCaseId` | `number` | * | At least one of `testCaseId` or `testExecutionId` required |
| `testExecutionId` | `number` | * | |
| `externalUrl` | `string` | Yes | Must be a valid `http`/`https` URL |
| `externalKey` | `string` | No | e.g., `PROJ-123`, `#42` |
| `title` | `string` | No | Issue title |

**Response:** `201 Created` — issue link object

### `PATCH /api/projects/:projectId/issue-links/:linkId`

Updates an issue link's title or status.

**Auth:** `PROJECT_ADMIN`, `QA`, or `DEV`

**Body:**

| Field | Type | Notes |
|---|---|---|
| `title` | `string` | New title (empty string clears it) |
| `status` | `string` | New status (e.g., `OPEN`, `CLOSED`) |

At least one field must be provided.

**Response:** `200 OK` — updated issue link object

### `DELETE /api/projects/:projectId/issue-links/:linkId`

Removes an issue link.

**Auth:** `PROJECT_ADMIN`, `QA`, or `DEV`

**Response:** `200 OK` `{ "success": true }`

### `POST /api/projects/:projectId/issue-links/create-issue`

Creates an external issue via the configured tracker and automatically links it to a test case or execution.

**Auth:** `PROJECT_ADMIN`, `QA`, or `DEV`

**Body:**

| Field | Type | Required | Notes |
|---|---|---|---|
| `testCaseId` | `number` | * | At least one of `testCaseId` or `testExecutionId` required |
| `testExecutionId` | `number` | * | |
| `title` | `string` | Yes | Issue title |
| `description` | `string` | No | Issue description/body |

**Response:** `201 Created` — issue link object with external URL and key

Returns `404` if no tracker is configured. Returns `400` if the tracker is disabled or external issue creation fails.

---

## Requirements (Traceability)

Manage requirements and link them to test cases for end-to-end traceability.

### `GET /api/projects/:projectId/requirements`

Lists all requirements for the project with linked test case counts and coverage status.

**Auth:** Any project member

**Response:** `200 OK`

```json
[
  {
    "id": 1,
    "externalId": "REQ-001",
    "title": "User login",
    "description": "Users must be able to log in",
    "source": "Jira",
    "testCaseCount": 3,
    "coverage": { "pass": 2, "fail": 1, "pending": 0, "blocked": 0, "skipped": 0, "notExecuted": 0 },
    "createdAt": "2025-03-08T00:00:00.000Z"
  }
]
```

### `POST /api/projects/:projectId/requirements`

Creates a new requirement.

**Auth:** `PROJECT_ADMIN` or `QA`

**Body:**

| Field | Type | Required | Notes |
|---|---|---|---|
| `title` | `string` | Yes | Requirement title |
| `externalId` | `string` | No | External tracker ID (e.g., JIRA-123) |
| `description` | `string` | No | Requirement description |
| `source` | `string` | No | Source system (e.g., Jira, Confluence) |

**Response:** `201 Created`

### `PATCH /api/projects/:projectId/requirements/:requirementId`

Updates a requirement.

**Auth:** `PROJECT_ADMIN` or `QA`

**Body:** Same fields as POST (all optional). At least one field required.

**Response:** `200 OK`

### `DELETE /api/projects/:projectId/requirements/:requirementId`

Deletes a requirement and all its test case links.

**Auth:** `PROJECT_ADMIN` or `QA`

**Response:** `200 OK` `{ "success": true }`

### `POST /api/projects/:projectId/requirements/:requirementId/test-cases`

Links test cases to a requirement.

**Auth:** `PROJECT_ADMIN` or `QA`

**Body:**

```json
{ "testCaseIds": [10, 20, 30] }
```

**Response:** `200 OK` `{ "linked": 3 }`

### `DELETE /api/projects/:projectId/requirements/:requirementId/test-cases?testCaseId=10`

Unlinks a test case from a requirement.

**Auth:** `PROJECT_ADMIN` or `QA`

**Response:** `200 OK` `{ "success": true }`

### `GET /api/projects/:projectId/requirements/matrix`

Returns the full traceability matrix with requirements, linked test cases, and latest execution statuses.

**Auth:** Any project member

**Response:** `200 OK`

```json
{
  "requirements": [
    {
      "id": 1,
      "externalId": "REQ-001",
      "title": "User login",
      "source": "Jira",
      "testCases": [
        { "id": 10, "key": "TC-0001", "title": "Login flow", "latestStatus": "PASS" }
      ]
    }
  ]
}
```

### `GET /api/projects/:projectId/requirements/matrix/export`

Exports the traceability matrix as CSV.

**Auth:** Any project member

**Response:** CSV file download with columns: Requirement ID, External ID, Title, Source, Test Case Key, Test Case Title, Latest Status

---

## Common Error Responses

| Status | Description |
|---|---|
| `400` | Bad request — invalid input, missing fields, or malformed JSON |
| `401` | Unauthenticated — no valid session or API key |
| `403` | Forbidden — authenticated but lacks required role |
| `404` | Resource not found |
| `409` | Conflict — duplicate key, concurrent edit conflict, or invalid state transition |
| `413` | Payload too large — request body exceeds 1 MB limit |
| `429` | Too many requests — rate limit exceeded (see [Rate Limiting](#rate-limiting)) |
| `503` | Service unavailable — database connectivity failure (health check only) |

All error responses follow one of these shapes:

```json
{ "error": "Human-readable message" }
```
or for validation errors:
```json
{ "error": { "fieldName": ["validation message"] } }
```

---

## Saved Filters

Saved filters allow users to save and quickly apply filter presets for test case lists.

### List saved filters

`GET /api/projects/:projectId/saved-filters?type=test_cases`

Returns the current user's saved filters for the project, ordered by sortOrder.

### Create saved filter

`POST /api/projects/:projectId/saved-filters`

```json
{ "name": "My failing tests", "filterType": "test_cases", "filters": { "priority": "HIGH,CRITICAL", "execStatus": "FAIL" } }
```

Returns `201` with the created filter. Name must be unique per user per project.

### Update saved filter

`PATCH /api/projects/:projectId/saved-filters/:filterId`

```json
{ "name": "New name", "filters": { "priority": "HIGH" } }
```

Only the filter owner can update. Returns the updated filter.

### Delete saved filter

`DELETE /api/projects/:projectId/saved-filters/:filterId`

Only the filter owner can delete. Returns `{ "success": true }`.

---

## Report Export & Sharing

### Export PDF

`GET /api/projects/:projectId/reports/pdf?from=2025-01-01&to=2025-01-31`

Generates a PDF report with environment summary, priority breakdown, top failing tests, and recent runs. Returns `application/pdf`.

Query params: `from`, `to`, `preset` (same as reports page).

### List shared report links

`GET /api/projects/:projectId/reports/share`

Returns all shared report links for the project.

### Create shared report link

`POST /api/projects/:projectId/reports/share`

```json
{ "name": "Q1 Report", "config": { "from": "2025-01-01", "to": "2025-03-31" }, "expiresInDays": 30 }
```

Returns `201` with `{ id, token, url }`. The URL at `/shared/:token` is publicly accessible without authentication.

Requires PROJECT_ADMIN or QA role.

### Revoke shared report link

`DELETE /api/projects/:projectId/reports/share/:shareId`

Requires PROJECT_ADMIN or QA role.

### Public shared report

`GET /shared/:token` (page route, not API)

Renders a read-only report view. No authentication required. Returns 404 if token invalid, 410 if expired.

---

## Report Schedules

### List schedules

`GET /api/projects/:projectId/reports/schedules`

Returns all report schedules for the project.

### Create schedule

`POST /api/projects/:projectId/reports/schedules`

```json
{
  "name": "Weekly Summary",
  "cronExpression": "0 9 * * 1",
  "recipientEmails": ["team@example.com"],
  "reportRange": "last_7_days"
}
```

Requires PROJECT_ADMIN role. Valid report ranges: `last_7_days`, `last_30_days`, `all`.

### Update schedule

`PATCH /api/projects/:projectId/reports/schedules/:scheduleId`

```json
{ "enabled": false }
```

Requires PROJECT_ADMIN role.

### Delete schedule

`DELETE /api/projects/:projectId/reports/schedules/:scheduleId`

Requires PROJECT_ADMIN role.

---

## Issue Link Status Sync

### Sync single issue link status

`POST /api/projects/:projectId/issue-links/:linkId/sync`

Fetches the current status from the external issue tracker (Jira/GitHub/GitLab/Gitea) and updates the status in the database. Not available for CUSTOM provider.

Requires PROJECT_ADMIN, QA, or DEV role.

### Bulk sync issue link statuses

`POST /api/projects/:projectId/issue-links/sync?testCaseId=123`

Syncs all issue links for the project (or scoped to a test case/execution). Returns `{ synced, failed, total }`.

Optional query params: `testCaseId`, `testExecutionId`.

---

## Inbound Issue Webhooks

Real-time issue status sync via webhooks from GitHub, GitLab, or Gitea. When an issue's state changes on the external platform, the webhook updates matching `issue_link` records and optionally marks linked test cases for retest.

### `POST /api/webhooks/issues`

**Auth:** None (public endpoint — use webhook secret for signature verification)

**Platform Detection Headers:**

| Header | Value | Provider |
|---|---|---|
| `X-GitHub-Event` | `issues` | GitHub |
| `X-Gitlab-Event` | `Issue Hook` | GitLab |
| `X-Gitea-Event` | `issues` | Gitea |

**Signature Verification:**

If `webhookSecret` is configured on the issue tracker config, the endpoint verifies the payload signature:

| Provider | Header | Format |
|---|---|---|
| GitHub | `X-Hub-Signature-256` | `sha256=<HMAC-SHA256 hex>` |
| GitLab | `X-Gitlab-Token` | Plain token string |
| Gitea | `X-Gitea-Signature` | `<HMAC-SHA256 hex>` |

**Matching Logic:**
1. Finds `issueTrackerConfig` records matching the provider + repository key (`projectKey`)
2. Finds `issueLink` records matching the project + provider + issue URL or key (`#<number>`)
3. Updates `status` and `statusSyncedAt` on matching links
4. If the issue is closed, sets `retestNeeded = true` on linked test cases

**GitHub example body:**
```json
{
  "action": "closed",
  "issue": {
    "number": 42,
    "state": "closed",
    "title": "Login button broken",
    "html_url": "https://github.com/org/repo/issues/42"
  },
  "repository": { "full_name": "org/repo" }
}
```

**Gitea example body:**
```json
{
  "action": "closed",
  "number": 42,
  "issue": {
    "number": 42,
    "state": "closed",
    "title": "Login button broken",
    "html_url": "https://gitea.example.com/org/repo/issues/42"
  },
  "repository": { "full_name": "org/repo" }
}
```

**Response `200 OK`:**
```json
{
  "received": true,
  "updated": 2,
  "retestMarked": 1
}
```

> **Setup:** Configure the webhook URL (`https://your-domain/api/webhooks/issues`) in your GitHub/GitLab/Gitea repository settings. Select "Issues" events only. Optionally set a secret that matches the `webhookSecret` in testmini's issue tracker configuration.

---

## Custom Fields

Per-project custom field definitions for test cases. Field values are stored in JSONB on `test_case_version`.

### List custom fields

`GET /api/projects/:projectId/custom-fields`

**Auth:** Project member (any role)

Returns all custom fields for the project, ordered by `sortOrder`.

**Response 200**
```json
[
  {
    "id": 1,
    "projectId": 1,
    "name": "Browser",
    "fieldType": "SELECT",
    "options": ["Chrome", "Firefox", "Safari"],
    "required": false,
    "sortOrder": 1,
    "createdBy": "user-1"
  }
]
```

### Create custom field

`POST /api/projects/:projectId/custom-fields`

**Auth:** PROJECT_ADMIN

```json
{
  "name": "Browser",
  "fieldType": "SELECT",
  "options": ["Chrome", "Firefox", "Safari"],
  "required": false
}
```

Valid field types: `TEXT`, `NUMBER`, `SELECT`, `MULTISELECT`, `DATE`, `CHECKBOX`, `URL`.

`options` is required for `SELECT` and `MULTISELECT` types.

**Response 201** — created field object.

### Update custom field

`PATCH /api/projects/:projectId/custom-fields/:fieldId`

**Auth:** PROJECT_ADMIN

```json
{ "name": "Updated Name", "options": ["A", "B"], "required": true, "sortOrder": 2 }
```

Note: `fieldType` cannot be changed after creation.

**Response 200** — updated field object.

### Delete custom field

`DELETE /api/projects/:projectId/custom-fields/:fieldId`

**Auth:** PROJECT_ADMIN

**Response 200** — `{ "success": true }`

---

## Execution Comments

Comments on individual test run executions. Supports threaded replies (one level deep).

### List execution comments

`GET /api/projects/:projectId/test-runs/:runId/executions/:executionId/comments`

**Auth:** Project member (any role)

Returns all comments for the execution, ordered by creation time.

**Response 200**
```json
[
  {
    "id": 1,
    "testExecutionId": 10,
    "userId": "user-1",
    "content": "This fails intermittently on CI.",
    "parentId": null,
    "createdAt": "2025-01-15T10:00:00Z",
    "updatedAt": "2025-01-15T10:00:00Z",
    "userName": "Alice",
    "userEmail": "alice@example.com",
    "userImage": null
  }
]
```

### Create execution comment

`POST /api/projects/:projectId/test-runs/:runId/executions/:executionId/comments`

**Auth:** PROJECT_ADMIN, QA, or DEV

```json
{ "content": "Looks like a timing issue.", "parentId": null }
```

`parentId` is optional — set to a top-level comment ID to create a reply. Replies cannot be nested further (parent must have `parentId: null`).

Content max length: 10,000 characters.

**Response 201** — created comment with user info.

### Update execution comment

`PATCH /api/projects/:projectId/test-runs/:runId/executions/:executionId/comments/:commentId`

**Auth:** Comment author or global admin

```json
{ "content": "Updated comment text." }
```

**Response 200** — updated comment object.

### Delete execution comment

`DELETE /api/projects/:projectId/test-runs/:runId/executions/:executionId/comments/:commentId`

**Auth:** Comment author or global admin

Deletes the comment and all its replies.

**Response 200** — `{ "success": true }`

---

## Branding

### Get branding asset

`GET /api/branding/:path`

**Auth:** None (public)

Serves uploaded branding assets (logo, favicon). Returns the file with appropriate MIME type and 24-hour cache header.

Supported formats: PNG, JPG, JPEG, SVG, WebP, ICO.

**Path validation:** The `:path` parameter must start with `branding/` and must not contain `..` or `//` (returns 400 if violated).

**Response 200** — binary file with `Content-Type` header.
**Response 404** — file not found.

---

## Parameterized Tests

### Test Case Parameters

Parameters define variable names (e.g., `username`, `password`) that can be used in test case steps as `{{variable}}` placeholders.

#### List Parameters

`GET /api/projects/:projectId/test-cases/:testCaseId/parameters`

**Auth:** Session or API Key (project access)

**Response 200:**
```json
[
  { "id": 1, "testCaseId": 42, "name": "username", "orderIndex": 0 },
  { "id": 2, "testCaseId": 42, "name": "password", "orderIndex": 1 }
]
```

#### Create Parameter

`POST /api/projects/:projectId/test-cases/:testCaseId/parameters`

**Auth:** PROJECT_ADMIN, QA, DEV

**Body:**
```json
{ "name": "username" }
```

**Response 201:** Created parameter object.

#### Update Parameter

`PATCH /api/projects/:projectId/test-cases/:testCaseId/parameters/:parameterId`

**Auth:** PROJECT_ADMIN, QA, DEV

**Body:**
```json
{ "name": "new_name", "orderIndex": 2 }
```

**Response 200:** `{ "success": true }`

#### Delete Parameter

`DELETE /api/projects/:projectId/test-cases/:testCaseId/parameters/:parameterId`

**Auth:** PROJECT_ADMIN, QA, DEV

**Response 200:** `{ "success": true }`

---

### Test Case Data Sets

Data sets are rows of parameter values for parameterized test cases. Each row maps parameter names to values. When a test run is created, parameterized test cases are expanded into one execution per data set row.

#### List Data Sets

`GET /api/projects/:projectId/test-cases/:testCaseId/datasets`

**Auth:** Session or API Key (project access)

**Response 200:**
```json
[
  { "id": 1, "testCaseId": 42, "name": "Valid admin", "values": { "username": "admin", "password": "pass123" }, "orderIndex": 0 },
  { "id": 2, "testCaseId": 42, "name": "Invalid user", "values": { "username": "", "password": "x" }, "orderIndex": 1 }
]
```

#### Create Data Set

`POST /api/projects/:projectId/test-cases/:testCaseId/datasets`

**Auth:** PROJECT_ADMIN, QA, DEV

**Body:**
```json
{ "name": "Valid admin", "values": { "username": "admin", "password": "pass123" } }
```

**Response 201:** Created data set object.

#### Update Data Set

`PATCH /api/projects/:projectId/test-cases/:testCaseId/datasets/:datasetId`

**Auth:** PROJECT_ADMIN, QA, DEV

**Body:**
```json
{ "name": "Updated label", "values": { "username": "new", "password": "val" } }
```

**Response 200:** `{ "success": true }`

#### Delete Data Set

`DELETE /api/projects/:projectId/test-cases/:testCaseId/datasets/:datasetId`

**Auth:** PROJECT_ADMIN, QA, DEV

**Response 200:** `{ "success": true }`

#### Import Data Sets from CSV

`POST /api/projects/:projectId/test-cases/:testCaseId/datasets/import`

**Auth:** PROJECT_ADMIN, QA, DEV

**Content-Type:** `multipart/form-data`

**Body:** `file` — CSV file. First row is headers (parameter names), subsequent rows are data values.

**Response 200:**
```json
{ "imported": 5 }
```

Missing parameters are automatically created.

---

### Shared Data Sets

Project-level reusable data sets that can be linked to multiple test cases.

#### List Shared Data Sets

`GET /api/projects/:projectId/shared-datasets`

**Auth:** Session or API Key (project access)

**Response 200:**
```json
[
  {
    "id": 1,
    "projectId": 10,
    "name": "Valid Users",
    "parameters": ["username", "password", "role"],
    "rows": [
      { "username": "admin", "password": "pass", "role": "admin" }
    ],
    "createdBy": "user_id",
    "createdAt": "2026-03-08T00:00:00.000Z"
  }
]
```

#### Create Shared Data Set

`POST /api/projects/:projectId/shared-datasets`

**Auth:** PROJECT_ADMIN, QA, DEV

**Body:**
```json
{
  "name": "Valid Users",
  "parameters": ["username", "password"],
  "rows": [
    { "username": "admin", "password": "pass123" }
  ]
}
```

**Response 201:** Created shared data set object.

#### Update Shared Data Set

`PATCH /api/projects/:projectId/shared-datasets/:datasetId`

**Auth:** PROJECT_ADMIN, QA, DEV

**Body:**
```json
{ "name": "Updated name", "parameters": ["a", "b"], "rows": [{ "a": "1", "b": "2" }] }
```

**Response 200:** `{ "success": true }`

#### Delete Shared Data Set

`DELETE /api/projects/:projectId/shared-datasets/:datasetId`

**Auth:** PROJECT_ADMIN, QA, DEV

**Response 200:** `{ "success": true }`

#### Link Shared Data Set to Test Case

`POST /api/projects/:projectId/shared-datasets/:datasetId/link`

**Auth:** PROJECT_ADMIN, QA, DEV

Copies the shared data set rows into the test case's data sets, and creates any missing parameters.

**Body:**
```json
{ "testCaseId": 42 }
```

**Response 200:**
```json
{ "linked": 3 }
```

---

## Exploratory Sessions

Timer-based exploratory testing sessions with free-form notes, screenshots, and test charters.

### List Sessions

`GET /api/projects/:projectId/exploratory-sessions`

**Auth:** Any project member

**Query params:**
- `status` (optional): `ACTIVE` | `PAUSED` | `COMPLETED`
- `limit` (optional, default 20, max 50)
- `offset` (optional, default 0)

**Response 200:**
```json
{
  "sessions": [
    {
      "id": 1,
      "title": "Login flow exploration",
      "charter": "Explore edge cases in login",
      "status": "ACTIVE",
      "startedAt": "2026-03-08T10:00:00Z",
      "pausedDuration": 0,
      "completedAt": null,
      "environment": "Staging",
      "tags": ["login", "security"],
      "createdBy": "John",
      "createdById": "user_abc123",
      "noteCount": 3
    }
  ],
  "total": 1
}
```

### Create Session

`POST /api/projects/:projectId/exploratory-sessions`

**Auth:** PROJECT_ADMIN, QA, DEV

**Body:**
```json
{
  "title": "Login flow exploration",
  "charter": "Explore edge cases in login",
  "environment": "Staging",
  "tags": ["login", "security"]
}
```

**Validation:**
- `title` (required): Max 500 characters
- `charter` (optional): String
- `environment` (optional): String
- `tags` (optional): Array of strings

**Response 201:** Created session object.

### Get Session

`GET /api/projects/:projectId/exploratory-sessions/:sessionId`

**Auth:** Any project member

**Response 200:** Session object with `notes` array and `creator` object.

### Update Session

`PATCH /api/projects/:projectId/exploratory-sessions/:sessionId`

**Auth:** PROJECT_ADMIN, QA, DEV

**Body:**
```json
{
  "action": "pause" | "resume" | "complete",
  "summary": "Found 2 bugs in login flow",
  "pausedDuration": 120
}
```

Other updatable fields: `title`, `charter`, `environment`, `tags`.

**State transition rules:**
- `pause`: Only from `ACTIVE` state
- `resume`: Only from `PAUSED` state
- `complete`: From `ACTIVE` or `PAUSED` state (not from `COMPLETED`)

**Response 200:** Updated session object.

**Error responses:**
- `400` - Invalid state transition (e.g., pausing a paused session)
- `400` - Empty title, no fields to update
- `404` - Session not found

### Delete Session

`DELETE /api/projects/:projectId/exploratory-sessions/:sessionId`

**Auth:** PROJECT_ADMIN, QA, DEV

**Response 200:** `{ "success": true }`

### Add Note

`POST /api/projects/:projectId/exploratory-sessions/:sessionId/notes`

**Auth:** PROJECT_ADMIN, QA, DEV

**Content-Type:** `multipart/form-data`

**Fields:**
- `content` (required): Note text
- `noteType` (optional, default `NOTE`): `NOTE` | `BUG` | `QUESTION` | `IDEA`
- `timestamp` (required): Elapsed seconds from session start (must be a non-negative number)
- `screenshot` (optional): Image file upload (max 10MB)

**Response 201:** Created note object.

### Delete Note

`DELETE /api/projects/:projectId/exploratory-sessions/:sessionId/notes/:noteId`

**Auth:** PROJECT_ADMIN, QA, DEV

Associated screenshot files are also deleted.

**Response 200:** `{ "success": true }`

---

## Approval Workflow

Manage test case approval status and history.

### Get Approval Status & History

`GET /api/projects/:projectId/test-cases/:testCaseId/approval`

**Auth:** Any project member (via `withProjectAccess`)

**Response 200:**
```json
{
  "approvalStatus": "DRAFT",
  "history": [
    {
      "id": 1,
      "fromStatus": "DRAFT",
      "toStatus": "IN_REVIEW",
      "userId": "abc123",
      "userName": "John Doe",
      "comment": null,
      "createdAt": "2026-03-08T10:00:00.000Z"
    }
  ]
}
```

### Perform Approval Action

`POST /api/projects/:projectId/test-cases/:testCaseId/approval`

**Auth:** PROJECT_ADMIN, QA, DEV (via `withProjectRole`)

**Request body:**
```json
{
  "action": "submit_review",
  "comment": "Optional comment (required for reject)"
}
```

**Valid actions and transitions:**

| Action | From Status | To Status | Notes |
|--------|------------|-----------|-------|
| `submit_review` | `DRAFT` | `IN_REVIEW` | Any editor can submit |
| `approve` | `IN_REVIEW` | `APPROVED` | PROJECT_ADMIN or QA only; cannot self-approve |
| `reject` | `IN_REVIEW` | `REJECTED` | PROJECT_ADMIN or QA only; comment required |
| `revert_draft` | `APPROVED`, `REJECTED` | `DRAFT` | Any editor can revert |

**Response 200:**
```json
{
  "approvalStatus": "IN_REVIEW",
  "fromStatus": "DRAFT"
}
```

**Errors:**
- `400` - Invalid action or invalid state transition
- `400` - Missing comment on reject
- `403` - Self-approval attempt or insufficient role
- `404` - Test case not found

---

## Teams

Teams provide an organizational layer above projects. A team groups users under shared ownership, and projects can be assigned to a team.

### Pages

Teams are managed through SvelteKit page routes (form actions), not REST API endpoints:

| Page | Description |
|------|-------------|
| `/teams` | List all teams the current user belongs to |
| `/teams/new` | Create a new team |
| `/teams/:teamId` | Team dashboard — members and assigned projects |
| `/teams/:teamId/settings` | Team settings — rename, description, manage members |

### Schema

**`team` table:**

| Column | Type | Notes |
|--------|------|-------|
| `id` | serial PK | |
| `name` | text | required |
| `description` | text | optional |
| `created_by` | text FK → user | |
| `created_at` | timestamp | |
| `updated_at` | timestamp | auto-updated |

**`team_member` table:**

| Column | Type | Notes |
|--------|------|-------|
| `id` | serial PK | |
| `team_id` | integer FK → team | cascade delete |
| `user_id` | text FK → user | cascade delete |
| `role` | enum | `OWNER`, `ADMIN`, `MEMBER` |
| `joined_at` | timestamp | |

Unique constraint on `(team_id, user_id)`.

### Roles

| Role | Permissions |
|------|-------------|
| `OWNER` | Full control — edit team, manage members, assign/remove projects, delete team |
| `ADMIN` | Manage members and project assignments |
| `MEMBER` | View team and assigned projects |

### Project Assignment

Projects are assigned to teams via `project.team_id` (nullable integer FK → team, set null on delete). This is backward compatible — projects without a team continue to work as before. When a project belongs to a team, it appears on the team dashboard and team members gain visibility into the project.

---

## Column Settings

Project-wide column visibility and ordering for the test case list view.

### Get Column Settings

```
GET /api/projects/:projectId/column-settings
```

**Auth:** Project member (any role)

**Response:**
```json
{
  "columnSettings": [
    { "id": "key", "visible": true },
    { "id": "title", "visible": true },
    { "id": "priority", "visible": true },
    { "id": "tags", "visible": false },
    { "id": "assignees", "visible": true },
    { "id": "updatedBy", "visible": true },
    { "id": "cf_1", "visible": true },
    { "id": "run_5", "visible": true }
  ]
}
```

Returns `null` if no settings have been configured yet (all columns visible by default).

### Update Column Settings

```
PUT /api/projects/:projectId/column-settings
```

**Auth:** PROJECT_ADMIN, QA, DEV

**Request body:**
```json
{
  "columnSettings": [
    { "id": "key", "visible": true },
    { "id": "title", "visible": true },
    { "id": "priority", "visible": false },
    { "id": "tags", "visible": true }
  ]
}
```

**Column IDs:**
- Static: `key`, `title`, `priority`, `tags`, `assignees`, `updatedBy`
- Custom fields: `cf_{fieldId}` (e.g., `cf_1`, `cf_2`)
- Test runs: `run_{runId}` (e.g., `run_5`, `run_12`)

Array order determines display order. Settings are project-wide (shared across all members).

**Response:**
```json
{ "success": true }
```

---

## Releases

### `GET /api/projects/:projectId/releases`

List all releases for the project with linked plan and run counts.

**Auth:** Session + project member

**Query parameters**

| Parameter | Type | Description |
|---|---|---|
| `status` | string | Optional. Filter by status: `PLANNING`, `IN_PROGRESS`, `READY`, `RELEASED` |

**Response 200**
```json
[
  {
    "id": 1,
    "name": "v1.0.0 Sprint 42",
    "version": "1.0.0",
    "description": "First release",
    "status": "PLANNING",
    "targetDate": "2025-06-01T00:00:00.000Z",
    "releaseDate": null,
    "createdBy": "John Doe",
    "createdAt": "2025-05-01T10:00:00.000Z",
    "planCount": 2,
    "runCount": 5
  }
]
```

---

### `POST /api/projects/:projectId/releases`

Create a new release.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body**
```json
{
  "name": "v1.0.0 Sprint 42",
  "version": "1.0.0",
  "description": "First release",
  "status": "PLANNING",
  "targetDate": "2025-06-01T00:00:00.000Z",
  "releaseDate": "2025-06-15T00:00:00.000Z"
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | Yes | Release name |
| `version` | string | No | Version label |
| `description` | string | No | Description |
| `status` | string | No | `PLANNING` (default), `IN_PROGRESS`, `READY`, `RELEASED` |
| `targetDate` | string | No | ISO 8601 date |
| `releaseDate` | string | No | ISO 8601 date |

**Response 201** — Created release object

---

### `GET /api/projects/:projectId/releases/:releaseId`

Get release detail including linked test plans, linked test runs with execution statistics, and aggregated stats.

**Auth:** Session + project member

**Response 200**
```json
{
  "id": 1,
  "name": "v1.0.0 Sprint 42",
  "version": "1.0.0",
  "description": "First release",
  "status": "PLANNING",
  "targetDate": "2025-06-01T00:00:00.000Z",
  "releaseDate": null,
  "createdByName": "John Doe",
  "plans": [
    { "id": 1, "name": "Sprint 12 Plan", "status": "ACTIVE", "milestone": "v2.5", "itemCount": 15 }
  ],
  "runs": [
    { "id": 10, "name": "Run 1", "status": "COMPLETED", "environment": "QA", "createdAt": "...", "total": 50, "pass": 45, "fail": 3, "blocked": 2 }
  ],
  "stats": { "total": 50, "pass": 45, "fail": 3, "blocked": 2, "passRate": 90 }
}
```

---

### `PATCH /api/projects/:projectId/releases/:releaseId`

Update release fields. All fields are optional; at least one must be provided.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body**
```json
{
  "name": "Updated Release",
  "version": "1.1.0",
  "status": "IN_PROGRESS",
  "targetDate": "2025-07-01T00:00:00.000Z"
}
```

**Response 200** — Updated release object

---

### `DELETE /api/projects/:projectId/releases/:releaseId`

Delete a release. Linked test plans and runs are unlinked (FK set to null), not deleted.

**Auth:** Session + `PROJECT_ADMIN`

**Response 200**
```json
{ "success": true }
```

---

### `GET /api/projects/:projectId/releases/:releaseId/readiness`

Get release readiness verdict based on linked test run execution statistics.

**Auth:** Session + project member

**Response 200**
```json
{
  "verdict": "NO_GO",
  "stats": { "total": 100, "pass": 95, "fail": 3, "blocked": 2, "pending": 0, "passRate": 95 },
  "runCount": 3,
  "blockingRuns": [{ "id": 1, "name": "Run 1", "fail": 2, "blocked": 1 }]
}
```

**Verdict logic:**

- **GO** — All tests pass, no failures or blocked executions
- **NO_GO** — Any failures or blocked executions exist
- **CAUTION** — No runs linked or pending executions remain

---

## Test Plan Sign-off

### List Sign-offs

`GET /api/projects/:projectId/test-plans/:planId/signoffs`

Returns sign-off history with user names.

### Submit Sign-off

`POST /api/projects/:projectId/test-plans/:planId/signoffs`

Roles: PROJECT_ADMIN, QA

```json
{
  "decision": "APPROVED | REJECTED",
  "comment": "Looks good to ship"
}
```

Sends notifications to plan creator and project admins.

**Sign-off completion guard:** When `project.requireSignoff = true`, the test plan PATCH endpoint blocks status transition to COMPLETED unless the latest sign-off is APPROVED.

---

## Retest on Defect Fix

### Create Retest Run

`POST /api/projects/:projectId/test-cases/retest-run`

Roles: PROJECT_ADMIN, QA, DEV

Creates a test run from all test cases with `retestNeeded = true`, then clears the flag.

```json
{
  "name": "Retest Run",
  "environment": "QA",
  "testCaseIds": [1, 2, 3]
}
```

All fields are optional. If `testCaseIds` is omitted, all retest-needed cases are included.

**Response:**
```json
{ "runId": 123, "executionCount": 5 }
```

### Auto-marking retest needed

When issue link sync endpoints (`POST .../issue-links/sync`, `POST .../issue-links/:id/sync`) or inbound issue webhooks (`POST /api/webhooks/issues`) detect that an issue's state changed to `"closed"` / `statusCategory` changed to `"done"`, the linked test case's `retestNeeded` flag is automatically set to `true`.

### Filtering

Test case list supports `?retestNeeded=true` URL parameter to filter only cases needing retest.

---

## Retest Comparison

### Get Comparison

`GET /api/projects/:projectId/test-runs/:runId/comparison`

Returns a side-by-side comparison of execution results between an original run and its retest run. Only available for runs that have `retestOfRunId` set.

**Response:**
```json
{
  "originalRunId": 40,
  "retestRunId": 50,
  "summary": { "total": 5, "improved": 3, "regressed": 0, "unchanged": 2 },
  "comparisons": [
    {
      "testCaseKey": "TC-0001",
      "title": "Login test",
      "priority": "HIGH",
      "originalStatus": "FAIL",
      "retestStatus": "PASS",
      "improved": true
    }
  ]
}
```

- **improved**: Status went from FAIL/BLOCKED to PASS
- **regressed**: Status went from PASS to FAIL/BLOCKED

---

## Reports Analytics

### Slowest Tests

Included in the reports page data. Shows the top 20 test cases by average execution duration (computed from `startedAt` and `completedAt` timestamps). Fields: `testCaseKey`, `title`, `priority`, `execCount`, `avgDuration` (ms), `maxDuration` (ms).

### Defect Density by Group

Included in the reports page data. Shows defect (issue link) count per test case group. Fields: `groupId`, `groupName`, `caseCount`, `defectCount`. Density is computed client-side as `defectCount / caseCount`.

### Run-level Duration Summary

The test run detail page includes a duration summary card with `totalDuration`, `avgDuration`, `minDuration`, `maxDuration` (all in ms), and `completedCount` — computed from executions that have both `startedAt` and `completedAt`.

---

## Risk Assessment

### `GET /api/projects/:projectId/test-cases/:testCaseId/risk`

Get risk assessment for a test case.

**Auth:** Session + project member

**Response 200**
```json
{ "id": 10, "riskImpact": "HIGH", "riskLikelihood": "MEDIUM", "riskLevel": "HIGH" }
```

### `PATCH /api/projects/:projectId/test-cases/:testCaseId/risk`

Update risk impact and likelihood. Risk level is auto-computed using a 4×4 matrix.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{ "riskImpact": "HIGH", "riskLikelihood": "MEDIUM" }
```

Values: `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, or `null` to clear.

**Response 200** — Updated risk with computed `riskLevel`

### `GET /api/projects/:projectId/risk-matrix`

Get aggregated risk matrix data (count of test cases per impact×likelihood cell).

**Auth:** Session + project member

**Response 200**
```json
{
  "matrix": [
    { "riskImpact": "HIGH", "riskLikelihood": "MEDIUM", "riskLevel": "HIGH", "count": 12 }
  ],
  "total": 100,
  "assessed": 45,
  "unassessed": 55
}
```

---

## Test Cycles

### `GET /api/projects/:projectId/test-cycles`

List all test cycles for a project, ordered by cycle number.

**Auth:** Session + project member

**Query parameters**

| Parameter | Type | Description |
|---|---|---|
| `status` | string | Optional. Filter by status: `PLANNED`, `IN_PROGRESS`, `COMPLETED` |

**Response 200**
```json
[
  {
    "id": 1,
    "name": "Sprint 5 Cycle",
    "cycleNumber": 5,
    "status": "PLANNED",
    "releaseId": 1,
    "startDate": "2026-03-01T00:00:00.000Z",
    "endDate": "2026-03-14T00:00:00.000Z",
    "createdBy": "John Doe",
    "createdAt": "2026-02-28T10:00:00.000Z",
    "runCount": 3
  }
]
```

---

### `POST /api/projects/:projectId/test-cycles`

Create a new test cycle. The `cycleNumber` must be unique within the project.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body**
```json
{
  "name": "Sprint 5 Cycle",
  "cycleNumber": 5,
  "releaseId": 1,
  "status": "PLANNED",
  "startDate": "2026-03-01",
  "endDate": "2026-03-14"
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | Yes | Cycle name |
| `cycleNumber` | integer | Yes | Unique cycle number within the project |
| `releaseId` | integer | No | Link to a release |
| `status` | string | No | `PLANNED` (default), `IN_PROGRESS`, `COMPLETED` |
| `startDate` | string | No | ISO 8601 date |
| `endDate` | string | No | ISO 8601 date |

**Response 201** — Created cycle object

**Response 409** — Cycle number already exists

---

### `GET /api/projects/:projectId/test-cycles/:cycleId`

Get cycle detail with linked test runs (including execution statistics) and a pass rate summary.

**Auth:** Session + project member

**Response 200**
```json
{
  "id": 1,
  "name": "Sprint 5 Cycle",
  "cycleNumber": 5,
  "status": "PLANNED",
  "releaseId": 1,
  "startDate": "2026-03-01T00:00:00.000Z",
  "endDate": "2026-03-14T00:00:00.000Z",
  "createdBy": "John Doe",
  "createdAt": "2026-02-28T10:00:00.000Z",
  "runs": [
    { "id": 10, "name": "Run 1", "environment": "QA", "status": "COMPLETED", "createdAt": "...", "total": 50, "passed": 45, "failed": 5 }
  ],
  "summary": { "runCount": 1, "totalTests": 50, "totalPassed": 45, "passRate": 90 }
}
```

---

### `PUT /api/projects/:projectId/test-cycles/:cycleId`

Update a test cycle. All fields are optional; at least one must be provided.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body**
```json
{
  "name": "Updated Cycle Name",
  "status": "IN_PROGRESS",
  "releaseId": 2,
  "startDate": "2026-03-05",
  "endDate": "2026-03-20"
}
```

**Response 200** — Updated cycle object

---

### `DELETE /api/projects/:projectId/test-cycles/:cycleId`

Delete a test cycle. Linked test runs are unlinked (not deleted).

**Auth:** Session + `PROJECT_ADMIN`

**Response 200**
```json
{ "success": true }
```

---

## Modules

Modules provide a hierarchical grouping mechanism for test cases. A module can have a parent module (via `parentModuleId`) to form a tree structure.

### `GET /api/projects/:projectId/modules`

List all modules for a project with test case counts. Returns a flat list; hierarchy is represented via `parentModuleId`.

**Auth:** Session + project member

**Response 200**
```json
[
  {
    "id": 1,
    "name": "Authentication",
    "parentModuleId": null,
    "description": "Login, SSO, OAuth",
    "sortOrder": 0,
    "createdAt": "2026-01-15T10:00:00.000Z",
    "testCaseCount": 15
  }
]
```

---

### `POST /api/projects/:projectId/modules`

Create a new module.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{ "name": "Authentication", "parentModuleId": null, "description": "Login, SSO, OAuth" }
```

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | Yes | Module name |
| `parentModuleId` | integer | No | Parent module ID for nesting |
| `description` | string | No | Description |

**Response 201** — Created module object

---

### `PUT /api/projects/:projectId/modules/:moduleId`

Update module name, parent, description, or sort order. All fields are optional; at least one must be provided.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{
  "name": "Updated Name",
  "parentModuleId": 2,
  "description": "Updated description",
  "sortOrder": 5
}
```

**Response 200** — Updated module object

---

### `DELETE /api/projects/:projectId/modules/:moduleId`

Delete a module. Test case links (`module_test_case` rows) are removed; test cases themselves are preserved.

**Auth:** Session + `PROJECT_ADMIN`

**Response 200**
```json
{ "success": true }
```

---

### `POST /api/projects/:projectId/modules/:moduleId/test-cases`

Link test cases to a module. Duplicates are silently skipped (conflict do nothing).

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{ "testCaseIds": [1, 2, 3] }
```

**Response 200**
```json
{ "added": 3 }
```

---

### `DELETE /api/projects/:projectId/modules/:moduleId/test-cases`

Unlink test cases from a module.

**Auth:** Session + `PROJECT_ADMIN | QA | DEV`

**Request body**
```json
{ "testCaseIds": [1, 2] }
```

**Response 200**
```json
{ "removed": 2 }
```

---

### `GET /api/projects/:projectId/modules/coverage`

Get per-module coverage data including test case count and pass/fail counts from the latest execution of each test case.

**Auth:** Session + project member

**Response 200**
```json
{
  "modules": [
    { "id": 1, "name": "Auth", "parentModuleId": null, "testCaseCount": 15, "passCount": 12, "failCount": 2 }
  ],
  "summary": { "totalModules": 5, "emptyModules": 1, "coveredModules": 4 }
}
```

---

## Cross-Environment Runs

### `POST /api/projects/:projectId/test-runs/cross-env`

Create multiple test runs at once — one per environment — with the same set of test cases.

**Auth:** Session + `PROJECT_ADMIN | QA`

**Request body**
```json
{
  "name": "Regression v2.1",
  "testCaseIds": [1, 2, 3],
  "environments": ["QA", "STAGE", "PROD"],
  "testPlanId": 1,
  "releaseId": 2,
  "testCycleId": 3
}
```

**Response 201**
```json
{
  "runs": [
    { "id": 10, "environment": "QA" },
    { "id": 11, "environment": "STAGE" },
    { "id": 12, "environment": "PROD" }
  ]
}
```

---

## Environment Matrix

### `GET /api/projects/:projectId/reports/env-matrix?runIds=10,11,12`

Compare test results across multiple runs (typically from different environments).

**Auth:** Session + project member

**Query parameters:** `runIds` — comma-separated run IDs (min 2)

**Response 200**
```json
{
  "environments": ["QA", "STAGE", "PROD"],
  "runs": [{ "id": 10, "name": "Regression v2.1 [QA]", "environment": "QA" }],
  "matrix": [{ "testCaseId": 1, "title": "Login", "results": { "QA": "PASS", "STAGE": "PASS", "PROD": "FAIL" } }],
  "envStats": [{ "runId": 10, "environment": "QA", "total": 50, "passed": 48, "failed": 2, "passRate": 96 }],
  "envSpecificFailures": [
    { "testCaseId": 1, "title": "Login", "failedIn": ["PROD"], "passedIn": ["QA", "STAGE"] }
  ]
}
```
