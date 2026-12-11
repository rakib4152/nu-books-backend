# FolioPress — PDF Book Reader Backend & API Gateway Architecture Manual

> **Document Version:** 1.1.0  
> **Target Environment:** Cloudflare Workers (API Gateway) + Hostinger Business Shared Hosting (Node.js Daemon & MySQL)  
> **Authentication Service:** **Better Auth** (Sole Auth Service — Prisma MySQL Adapter + Bearer Plugin, mounted at `/api/v1/auth/*`)  
> **Primary Classification Domain:** `Subject → Year → Book → PDF File → Chapter → Subchapter`  
> **Author & Category Models:** **STRICTLY FORBIDDEN** (Subject is the sole taxonomic entity; No Author model exists).

---

## 1. System Objective & Core Hierarchy

FolioPress is a high-performance, production-grade backend engine and API Gateway designed for a paid PDF Book Reader platform. The platform serves both an administrative dashboard for digital book management and an Expo React Native mobile client for students and readers.

### 1.1 The Domain Hierarchy

The entire data and routing architecture strictly adheres to a 6-tier nested relationship:

```
Subject (e.g., English, Bangla, Mathematics)
  │
  └── SubjectYear (e.g., 2025, 2026)
        │
        └── Book (e.g., English Grammar & Composition PDF)
              │
              ├── PdfFile (Versions: v1, v2 with SHA-256 integrity)
              │
              └── Chapter (Level 1: Chapter 1: Sentence Types)
                    │
                    └── Subchapter (Level 2: 1.1 Simple, Complex Transformation)
```

### 1.2 Strict Domain Rules
1. **No Author Model:** There is no Author entity, table, relation, or endpoint. Books do not have authors.
2. **No Category Model:** Subject serves as the primary and only top-level taxonomy.
3. **Subject-Year Isolation:** A Subject contains multiple calendar years. Different subjects may contain identical year values (e.g., English 2025 and Bangla 2025) without collision, enforced via a composite unique constraint `@@unique([subjectId, year])`.
4. **Multi-Version PDF Vault:** A Book can have multiple uploaded PDF file revisions.
5. **Paid & Free Books:** Books have an `isPaid` boolean flag and an associated price. Access to paid books requires active `Entitlement` records verified at the API Gateway level.

---

## 2. Microservices Architecture Map & API Gateway Design

The system is decomposed into a lightweight Edge API Gateway and an upstream Node.js Microservices Daemon running on Hostinger.

```
┌────────────────────────────────────────────────────────────────────────┐
│                        CLIENT APPLICATIONS                             │
│      [Admin Web Dashboard]           [Expo React Native Reader]        │
└───────────────────┬────────────────────────────────┬───────────────────┘
                    │ HTTPS                          │ HTTPS
                    ▼                                ▼
┌────────────────────────────────────────────────────────────────────────┐
│           CLOUDFLARE WORKERS API GATEWAY (apps/api)                    │
│   • Edge Routing (/api/v1/*)          • Sliding-Window Rate Limiting   │
│   • CORS Allowlist Enforcement        • Distributed Tracing (Req-ID)  │
│   • Better Auth Session Verification  • Role-Based Access (RBAC)       │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ Authenticated HTTPS
                                    │ Header: X-Worker-Authorization: Bearer <SECRET>
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│        HOSTINGER NODE.JS PRISMA DAEMON (apps/database-service)         │
│   Port 4000 / Passenger / PM2 on Hostinger Business Hosting            │
│                                                                        │
│   ┌───────────────────────┐              ┌──────────────────────────┐  │
│   │ 0. Better Auth Service│              │ 1. Subject Service       │  │
│   ├───────────────────────┤              ├──────────────────────────┤  │
│   │ 2. SubjectYear Service│              │ 3. Book Service          │  │
│   ├───────────────────────┤              ├──────────────────────────┤  │
│   │ 4. Chapter Tree Svc   │              │ 5. PDF Engine Service    │  │
│   ├───────────────────────┤              ├──────────────────────────┤  │
│   │ 6. Access & Entitlement│             │ 7. Reader Sync & Audit   │  │
│   └───────────────────────┘              └──────────────────────────┘  │
│                                   │                                    │
│                 Prisma ORM (Local TCP 127.0.0.1:3306)                  │
│                                   ▼                                    │
│               ┌──────────────────────────────────────┐                 │
│               │   HOSTINGER BUSINESS MYSQL DATABASE  │                 │
│               │   (InnoDB, UTF8mb4, Normalized)      │                 │
│               └──────────────────────────────────────┘                 │
└────────────────────────────────────────────────────────────────────────┘
```

### 2.1 Microservices Responsibility Matrix

| Microservice | Route Prefix | Responsibility |
| :--- | :--- | :--- |
| **Edge API Gateway** | `/api/v1/*` | Rate limiting, CORS, tracing, Better Auth session check, upstream routing. |
| **Better Auth Service** | `/api/v1/auth/*` | Sole authentication service (email/password, HttpOnly cookies, Bearer tokens for Expo RN, RBAC roles via Prisma MySQL). |
| **Subject Service** | `/api/v1/admin/subjects` | CRUD operations for subjects, ordering, active status toggles. |
| **SubjectYear Service** | `/api/v1/admin/subject-years` | Manages year associations per subject with composite uniqueness. |
| **Book Service** | `/api/v1/admin/books` | Book lifecycle, pricing, draft/published status transitions, cascading deletions. |
| **Chapter Service** | `/api/v1/admin/chapters` | Chapter hierarchy, nested subchapters, page coordinates, drag-and-drop reordering. |
| **PDF Processing Service** | `/api/v1/admin/processing-jobs` | Multi-tier outline extraction (`pdfjs-dist` → Text Regex → Gemini AI), background jobs. |
| **Access & Entitlements** | `/api/v1/admin/access` | Manages purchase grants, revoking licenses, verifying paid book access. |
| **Reader Sync Service** | `/api/v1/reader/*` | High-frequency reader progress tracking, bookmarking, highlights for Expo RN. |
| **Audit Service** | `/api/v1/admin/audit-logs` | Immutable logging of administrative actions and pipeline transitions. |

### 2.2 Authentication Architecture (Better Auth — Mandatory & Exclusive)

**Better Auth** is the sole authentication and session management service across the entire FolioPress platform. All custom login, JWT, and session services have been permanently removed and must never be reintroduced.

- **Server Instance (`apps/database-service/src/auth.ts`):**
  - Runs inside the Hostinger Node.js daemon with direct Prisma ORM access to Hostinger MySQL (`prismaAdapter(prisma, { provider: 'mysql' })`).
  - Mounted at `/api/v1/auth/*` via `toNodeHandler(auth)` from `better-auth/node` **before** `express.json()` so Better Auth parses raw request streams cleanly.
  - Persists identities and sessions in Better Auth's core MySQL tables (`users`, `sessions`, `accounts`, `verifications`) created in migration `0002_better_auth`.
  - Uses `emailAndPassword` authentication and attaches `role` (`ADMIN`, `EDITOR`, `USER`) via `user.additionalFields.role` with `input: false` to prevent privilege escalation on sign-up.
  - Enables the `bearer()` plugin (`better-auth/plugins`) so both browser cookies and mobile Bearer tokens are supported natively.
- **API Gateway Integration (`apps/api/src/index.ts` & `apps/api/src/middleware/better-auth.ts`):**
  - Proxies every `/api/v1/auth/*` request directly to the Hostinger Better Auth handler over the authenticated `X-Worker-Authorization` bridge.
  - Validates sessions on protected `/api/v1/admin/*` and `/api/v1/reader/*` routes by calling `GET /api/v1/auth/get-session` with the caller's `Cookie` or `Authorization: Bearer` header.
  - Strips any untrusted client-provided `X-Auth-*` or `X-Worker-Authorization` headers before injecting verified `X-Auth-User-Id`, `X-Auth-User-Role`, `X-Auth-User-Email`, and `X-Auth-Session-Id` headers downstream.
- **Client Consumption:**
  - **Next.js Admin Dashboard:** Uses Better Auth HttpOnly cookies (`better-auth.session_token`) with explicit allowlisted CORS origins (`credentials: 'include'`).
  - **Expo React Native Reader App:** Uses the Better Auth `bearer()` plugin (`set-auth-token` response header on sign-in, sent as `Authorization: Bearer <token>` on API calls).

### 2.3 Subject-Year Cross-Year Access Guard Middleware (Contact Page Redirect)

Users enrolled in a specific `Subject` + `Year` (e.g., `English / 2025`) are strictly prevented from entering another `Year` (e.g., `English / 2026`) across all reader APIs. Any unauthorized cross-year attempt automatically directs the user to the **Contact Page** (`CONTACT_PAGE_URL`, default `/contact`).

- **Dual-Layer Enforcement:**
  1. **Cloudflare Worker API Gateway (`apps/api/src/middleware/subject-year-guard.ts`):** Extracts target `subjectId`, `year`, `subjectYearId`, `bookId`, or `chapterId` from path params, query params, or JSON body and verifies enrollment via `GET /api/v1/internal/access/verify-subject-year` before forwarding. Fails closed if verification is unavailable.
  2. **Hostinger Node.js Daemon (`apps/database-service/src/middleware/subject-year-guard.ts`):** Enforces the same rule directly as Express middleware (`enforceSubjectYearAccess`) on `/api/v1/subjects/:subjectId/years/:year*`, `/api/v1/subject-years/:subjectYearId*`, `/api/v1/books*`, and `/api/v1/reader/*`.
- **Role Rules:**
  - `ADMIN` and `EDITOR` bypass reader year restrictions.
  - `USER` access is resolved from `subject_year_enrollments` (`0003_subject_year_enrollments`) and active `entitlements`.
- **Contact Page Redirect Contract:**
  - **Browser / HTML navigation (`Accept: text/html` without `application/json`, or `?redirect=true`):** Responds with **HTTP `302 Found`** and `Location: <CONTACT_PAGE_URL>?reason=cross_year_restricted&subject=...&requestedYear=...&allowedYears=...`.
  - **REST / SPA / Expo React Native clients:** Responds with **HTTP `403 Forbidden`**, header `X-Redirect-To: <CONTACT_PAGE_URL>?...`, and JSON body containing `error.code = "CROSS_YEAR_ACCESS_DENIED"`, `error.action = "REDIRECT_CONTACT"`, `error.redirectTo`, and `error.contactUrl`.

---

## 3. Cloudflare Workers to Hostinger MySQL Connectivity Protocol

### 3.1 The Technical Barrier: Why Workers Cannot Direct-Connect to Hostinger MySQL
- **Hostinger Shared Hosting Firewall (CloudLinux & cPanel):** Hostinger Business shared plans enforce strict ingress firewall policies. Incoming TCP connections on port 3306 from arbitrary dynamic IPs (such as Cloudflare Edge IP ranges) are dropped by default by `cPHulk` and `iptables`.
- **Node.js TCP Sockets in V8 Isolates:** Cloudflare Workers execute in lightweight V8 isolates. Standard Node.js TCP drivers (`mysql2`, `node-mysql`) require persistent socket pools, which are not natively supported in standard serverless workers without specialized connection proxies.
- **Connection Spikes:** A surge of edge requests can open hundreds of unpooled MySQL TCP sockets, instantly exceeding Hostinger's `max_connections` (typically 30–50 connections on shared plans) and triggering account suspension.

### 3.2 The Supported Solution: Secure Node.js Bridge Daemon
1. **Localhost MySQL Connection:** A lightweight Node.js daemon (`apps/database-service`) runs directly on Hostinger using cPanel's built-in "Setup Node.js App" feature (or a Hostinger VPS). It connects to MySQL over local loopback (`127.0.0.1:3306`) using Prisma Client with a managed connection pool (`connection_limit=10`).
2. **Mutual Secret Authentication:** The Cloudflare Worker communicates with the Hostinger Node.js daemon over authenticated HTTPS. Every request sent by the Worker includes the secret header:
   ```http
   X-Worker-Authorization: Bearer <DB_SERVICE_SECRET>
   X-Request-Id: <UUIDv4>
   X-Auth-User-Id: <USER_ID>
   X-Auth-User-Role: <ROLE>
   ```
3. **Rejection of Untrusted Traffic:** Any request hitting the Hostinger daemon without a matching `DB_SERVICE_SECRET` receives an immediate `401 Unauthorized`.
4. **Data Privacy:** Database credentials (`DATABASE_URL`, MySQL user/password) remain strictly private on the Hostinger server environment and are never exposed to Cloudflare or client bundles.

---

## 4. Prisma Relational Schema & MySQL DDL Migration Reference

### 4.1 Prisma Schema (`prisma/schema.prisma`)

```prisma
datasource db {
  provider = "mysql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

enum Role {
  ADMIN
  EDITOR
  USER
}

enum BookStatus {
  DRAFT
  PROCESSING
  PUBLISHED
  ARCHIVED
}

enum ChapterSource {
  PDF_OUTLINE
  TEXT_EXTRACTION
  AI_GENERATED
  MANUAL
}

enum JobStatus {
  PENDING
  PROCESSING
  COMPLETED
  FAILED
}

enum EntitlementStatus {
  ACTIVE
  REVOKED
  EXPIRED
}

model User {
  id              String            @id @default(uuid()) @db.VarChar(36)
  name            String            @db.VarChar(128)
  email           String            @unique @db.VarChar(191)
  emailVerified   Boolean           @default(false)
  image           String?           @db.VarChar(512)
  role            Role              @default(USER)
  sessions        Session[]
  accounts        Account[]
  entitlements    Entitlement[]
  readingProgress ReadingProgress[]
  bookmarks       Bookmark[]
  highlights      Highlight[]
  createdAt       DateTime          @default(now())
  updatedAt       DateTime          @updatedAt

  @@map("users")
}

model Session {
  id        String   @id @default(uuid()) @db.VarChar(36)
  expiresAt DateTime
  token     String   @unique @db.VarChar(255)
  ipAddress String?  @db.VarChar(64)
  userAgent String?  @db.Text
  userId    String   @db.VarChar(36)
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([userId])
  @@index([expiresAt])
  @@map("sessions")
}

model Account {
  id                    String    @id @default(uuid()) @db.VarChar(36)
  accountId             String    @db.VarChar(191)
  providerId            String    @db.VarChar(64)
  userId                String    @db.VarChar(36)
  user                  User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  accessToken           String?   @db.Text
  refreshToken          String?   @db.Text
  idToken               String?   @db.Text
  accessTokenExpiresAt  DateTime?
  refreshTokenExpiresAt DateTime?
  scope                 String?   @db.Text
  password              String?   @db.VarChar(255)
  createdAt             DateTime  @default(now())
  updatedAt             DateTime  @updatedAt

  @@index([userId])
  @@unique([providerId, accountId])
  @@map("accounts")
}

model Verification {
  id         String   @id @default(uuid()) @db.VarChar(36)
  identifier String   @db.VarChar(191)
  value      String   @db.Text
  expiresAt  DateTime
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt

  @@index([identifier])
  @@map("verifications")
}

model Subject {
  id          String        @id @default(cuid())
  name        String
  slug        String        @unique
  description String?       @db.Text
  sortOrder   Int           @default(0)
  isActive    Boolean       @default(true)
  createdAt   DateTime      @default(now())
  updatedAt   DateTime      @updatedAt
  years       SubjectYear[]

  @@map("subjects")
}

model SubjectYear {
  id        String   @id @default(cuid())
  subjectId String
  year      Int
  sortOrder Int      @default(0)
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  subject   Subject  @relation(fields: [subjectId], references: [id], onDelete: Cascade)
  books     Book[]

  @@unique([subjectId, year], name: "subject_year_unique")
  @@index([subjectId])
  @@map("subject_years")
}

model Book {
  id            String            @id @default(cuid())
  subjectYearId String
  title         String
  slug          String            @unique
  description   String?           @db.Text
  language      String            @default("en")
  coverUrl      String?           @db.VarChar(512)
  status        BookStatus        @default(DRAFT)
  isPaid        Boolean           @default(false)
  price         Decimal           @default(0.00) @db.Decimal(10, 2)
  totalPages    Int               @default(0)
  createdAt     DateTime          @default(now())
  updatedAt     DateTime          @updatedAt
  subjectYear   SubjectYear       @relation(fields: [subjectYearId], references: [id], onDelete: Cascade)
  pdfFiles      PdfFile[]
  chapters      Chapter[]
  jobs          PdfProcessingJob[]
  entitlements  Entitlement[]
  progress      ReadingProgress[]
  bookmarks     Bookmark[]
  highlights    Highlight[]

  @@index([subjectYearId])
  @@index([status])
  @@map("books")
}

model PdfFile {
  id                 String             @id @default(cuid())
  bookId             String
  version            Int                @default(1)
  originalName       String
  storageKey         String             @db.VarChar(512)
  mimeType           String             @default("application/pdf")
  fileSize           BigInt
  sha256             String             @db.VarChar(64)
  totalPages         Int                @default(0)
  hasOutline         Boolean            @default(false)
  outlineExtractedAt DateTime?
  createdAt          DateTime           @default(now())
  book               Book               @relation(fields: [bookId], references: [id], onDelete: Cascade)
  jobs               PdfProcessingJob[]

  @@index([bookId])
  @@map("pdf_files")
}

model Chapter {
  id            String        @id @default(cuid())
  bookId        String
  parentId      String?
  title         String
  chapterNumber Int?
  sortOrder     Int           @default(0)
  pageIndex     Int
  pageNumber    Int
  destinationX  Float?        @default(72.0)
  destinationY  Float?        @default(720.0)
  level         Int           @default(1)
  source        ChapterSource @default(MANUAL)
  isVisible     Boolean       @default(true)
  createdAt     DateTime      @default(now())
  updatedAt     DateTime      @updatedAt
  book          Book          @relation(fields: [bookId], references: [id], onDelete: Cascade)
  parent        Chapter?      @relation("SubChapters", fields: [parentId], references: [id], onDelete: Cascade)
  subchapters   Chapter[]     @relation("SubChapters")

  @@index([bookId])
  @@index([parentId])
  @@index([sortOrder])
  @@map("chapters")
}

model PdfProcessingJob {
  id           String     @id @default(cuid())
  bookId       String
  pdfFileId    String?
  status       JobStatus  @default(PENDING)
  attempts     Int        @default(0)
  errorMessage String?    @db.Text
  startedAt    DateTime?
  completedAt  DateTime?
  createdAt    DateTime   @default(now())
  updatedAt    DateTime   @updatedAt
  book         Book       @relation(fields: [bookId], references: [id], onDelete: Cascade)
  pdfFile      PdfFile?   @relation(fields: [pdfFileId], references: [id], onDelete: SetNull)

  @@index([bookId])
  @@index([status])
  @@map("pdf_processing_jobs")
}

model Entitlement {
  id               String            @id @default(cuid())
  userId           String
  bookId           String
  status           EntitlementStatus @default(ACTIVE)
  purchasedAt      DateTime          @default(now())
  expiresAt        DateTime?
  paymentReference String?
  user             User              @relation(fields: [userId], references: [id], onDelete: Cascade)
  book             Book              @relation(fields: [bookId], references: [id], onDelete: Cascade)

  @@unique([userId, bookId])
  @@index([userId])
  @@index([bookId])
  @@map("entitlements")
}

model ReadingProgress {
  id               String   @id @default(cuid())
  userId           String
  bookId           String
  currentChapterId String?
  currentPage      Int      @default(1)
  progressPercent  Float    @default(0.0)
  lastReadAt       DateTime @default(now())
  user             User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  book             Book     @relation(fields: [bookId], references: [id], onDelete: Cascade)

  @@unique([userId, bookId])
  @@index([userId])
  @@map("reading_progress")
}

model Bookmark {
  id        String   @id @default(cuid())
  userId    String
  bookId    String
  pageIndex Int
  title     String?
  createdAt DateTime @default(now())
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  book      Book     @relation(fields: [bookId], references: [id], onDelete: Cascade)

  @@index([userId, bookId])
  @@map("bookmarks")
}

model Highlight {
  id          String   @id @default(cuid())
  userId      String
  bookId      String
  pageIndex   Int
  textSnippet String   @db.Text
  color       String   @default("#fef08a")
  note        String?  @db.Text
  createdAt   DateTime @default(now())
  user        User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  book        Book     @relation(fields: [bookId], references: [id], onDelete: Cascade)

  @@index([userId, bookId])
  @@map("highlights")
}

model AuditLog {
  id         String   @id @default(uuid()) @db.VarChar(36)
  actorId    String?  @db.VarChar(36)
  action     String   @db.VarChar(64)
  entityType String   @db.VarChar(64)
  entityId   String   @db.VarChar(64)
  metadata   String?  @db.Text
  createdAt  DateTime @default(now())

  @@index([entityType, entityId])
  @@index([actorId])
  @@index([createdAt])
  @@map("audit_logs")
}
```

---

## 5. PDF Automatic Chapter Extraction Engine

The core value proposition of FolioPress is automated, high-precision chapter and subchapter extraction immediately after PDF upload. The extraction engine uses a 3-tier fallback pipeline:

```
                  ┌──────────────────────────────┐
                  │   Uploaded PDF Document      │
                  └──────────────┬───────────────┘
                                 │
                                 ▼
                     [Tier 1: PDF Catalog Outline]
                     Does native /Outlines exist?
                                 │
                   ┌─────────────┴─────────────┐
                   │ YES                       │ NO
                   ▼                           ▼
        Parse Bookmark Tree        [Tier 2: Text Heading Scanner]
        • Unicode titles           Scan pages for structural regex:
        • Destination coords       "Chapter \d+", "অধ্যায় \d+", etc.
        • Level nesting                        │
                   │             ┌─────────────┴─────────────┐
                   │             │ Headings Found            │ No Headings
                   ▼             ▼                           ▼
            ┌─────────────────────────────┐        [Tier 3: Gemini AI]
            │ Save Chapters Transaction   │        Structured JSON Extraction
            │ • Destination X/Y           │        via GenAI SDK
            │ • Page index / number       │                  │
            │ • Nested subchapters        │                  │
            └──────────────┬──────────────┘                  │
                           │◄────────────────────────────────┘
                           ▼
            Job Status: COMPLETED
            Book Status: DRAFT (Ready for Admin Review & Publish)
```

### 5.1 Tier 1: Native PDF Catalog Outline Extraction
- Uses `pdfjs-dist` to inspect `pdfDoc.getOutline()`.
- Resolves explicit destination tuples `[pageRef, { name: 'XYZ' }, x, y, zoom]`.
- Determines exact 0-indexed `pageIndex` and 1-indexed `pageNumber`.
- Recursively processes nested bookmarks to establish `parentId` and `level` (Level 1 chapters, Level 2 subchapters).

### 5.2 Tier 2: Heuristic Text Heading Pattern Scanner
If bookmarks are absent:
- Extracts page text streams page-by-page.
- Evaluates line headings matching bilingual patterns:
  - English: `^(?:Chapter|Section|Part|Unit)\s+(\d+|[IVXLCDM]+)[:.\s]+(.*)$`
  - Bangla: `^(?:অধ্যায়|অধ্যায়|পরিচ্ছেদ|পাঠ)\s+([০-৯\d]+)[:.\s]+(.*)$`
- Assigns coordinate bounds based on text position (`y` baseline).

### 5.3 Tier 3: Gemini 2.5 Flash Structured Fallback
For complex scanned or unformatted PDFs:
- Employs `@google/genai` with model `gemini-2.5-flash`.
- Uses JSON schema mode to extract an array of chapters with titles and page offsets.
- Source tag marked as `AI_GENERATED`.

---

## 6. Complete REST API Gateway Specification (`/api/v1`)

All endpoints are exposed under `/api/v1` through the Cloudflare Worker API Gateway.

### 6.1 Standard Response Envelopes

#### Success Response
```json
{
  "success": true,
  "data": { ... },
  "meta": {
    "requestId": "d8a1c902-6b99-4d6a-9f44-8cbefd927a42",
    "total": 12,
    "timestamp": "2026-10-29T12:00:00Z"
  }
}
```

#### Error Response
```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Subject name is required",
    "details": null
  },
  "meta": {
    "requestId": "d8a1c902-6b99-4d6a-9f44-8cbefd927a42"
  }
}
```

### 6.2 Endpoint Directory

#### System & Gateway
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/health` | None | Edge and microservice health check. |
| `GET` | `/api/v1/gateway/services` | None | Dynamic service catalog and hierarchy metadata. |

#### Authentication (Better Auth — Sole Auth Service)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/auth/sign-up/email` | None | Register a new reader account (`role` locked to `USER` via `input: false`). |
| `POST` | `/api/v1/auth/sign-in/email` | None | Authenticate with email/password; sets HttpOnly cookie and returns `set-auth-token` Bearer header. |
| `GET` | `/api/v1/auth/get-session` | Cookie / Bearer | Returns the active Better Auth session and user profile (also used by API Gateway). |
| `POST` | `/api/v1/auth/sign-out` | Cookie / Bearer | Revokes the active Better Auth session in MySQL. |
| `GET` | `/api/v1/auth/list-sessions` | Cookie / Bearer | Lists all active sessions for the current user. |

#### Subject Service (Admin)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/admin/subjects` | Admin/Editor | Lists all subjects with year counts and book counts. |
| `GET` | `/api/v1/admin/subjects/:id` | Admin/Editor | Retrieves single subject details. |
| `POST` | `/api/v1/admin/subjects` | Admin | Creates a new subject `{ name, slug, description, sortOrder }`. |
| `PUT` | `/api/v1/admin/subjects/:id` | Admin | Updates subject metadata. |
| `DELETE` | `/api/v1/admin/subjects/:id` | Admin | Deletes subject (blocked if active books exist). |

#### Subject Year Service (Admin)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/admin/subject-years` | Admin/Editor | Lists years (optional filter `?subjectId=...`). |
| `POST` | `/api/v1/admin/subject-years` | Admin | Creates year under subject `{ subjectId, year }`. |
| `PUT` | `/api/v1/admin/subject-years/:id`| Admin | Modifies year number or sort order. |
| `DELETE` | `/api/v1/admin/subject-years/:id`| Admin | Deletes year (blocked if books exist). |

#### Book Service (Admin)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/admin/books` | Admin/Editor | Lists books with subject/year filter and status. |
| `GET` | `/api/v1/admin/books/:id` | Admin/Editor | Full book details with latest PDF metadata. |
| `POST` | `/api/v1/admin/books` | Admin | Creates a book `{ subjectYearId, title, isPaid, price }`. |
| `PUT` | `/api/v1/admin/books/:id` | Admin | Updates title, slug, price, cover URL. |
| `PATCH` | `/api/v1/admin/books/:id/status`| Admin | Updates status (`DRAFT`, `PUBLISHED`, `ARCHIVED`). |
| `DELETE` | `/api/v1/admin/books/:id` | Admin | Deletes book with cascading chapters and files. |

#### Chapter Service (Admin)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/admin/books/:bookId/chapters` | Admin/Editor | Returns flat list and nested recursive tree. |
| `POST` | `/api/v1/admin/chapters` | Admin | Adds manual chapter `{ bookId, parentId, title, pageIndex }`. |
| `PUT` | `/api/v1/admin/chapters/:id` | Admin | Updates title, page index, visibility. |
| `DELETE` | `/api/v1/admin/chapters/:id` | Admin | Deletes chapter and all its subchapters. |
| `POST` | `/api/v1/admin/books/:bookId/chapters/reorder` | Admin | Batch reorders chapters `{ items: [{ id, sortOrder, parentId, level }] }`. |

#### PDF Processing Service (Admin)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/admin/processing-jobs` | Admin/Editor | Lists all extraction jobs and failure diagnostics. |
| `POST` | `/api/v1/admin/processing-jobs/:id/retry` | Admin | Retries a failed extraction job. |

#### Access, Enrollments & Subject-Year Scoping (Admin)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/admin/access/entitlements` | Admin | Lists active paid book licenses. |
| `POST` | `/api/v1/admin/access/grant` | Admin | Grants manual book access `{ userId, bookId }`. |
| `POST` | `/api/v1/admin/access/revoke` | Admin | Revokes access `{ entitlementId }`. |
| `GET` | `/api/v1/admin/access/subject-years` | Admin | Lists user Subject-Year enrollments (optional `?userId=...`). |
| `POST` | `/api/v1/admin/access/subject-years/grant` | Admin | Enrolls a user into a specific Subject + Year `{ userId, subjectYearId }`. |
| `POST` | `/api/v1/admin/access/subject-years/revoke` | Admin | Revokes a Subject-Year enrollment `{ enrollmentId }`. |

#### Public & Guarded Reader Service (Expo React Native & Web Reader)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/contact` | Public | Support contact payload used as destination when cross-year access is denied. |
| `GET` | `/api/v1/subjects/:subjectId/years/:year` | User (Guarded) | Enters a specific Subject + Year; redirects to Contact Page if user is locked to another year. |
| `GET` | `/api/v1/subjects/:subjectId/years/:year/books` | User (Guarded) | Lists books in a Subject + Year; redirects to Contact Page on cross-year attempt. |
| `GET` | `/api/v1/subject-years/:subjectYearId` | User (Guarded) | Fetches SubjectYear details; redirects to Contact Page on cross-year attempt. |
| `GET` | `/api/v1/subject-years/:subjectYearId/books` | User (Guarded) | Lists books in a SubjectYear; redirects to Contact Page on cross-year attempt. |
| `GET` | `/api/v1/books` | Optional User (Guarded) | Returns published catalog scoped to user's enrolled year(s); redirects to Contact Page if querying another year. |
| `GET` | `/api/v1/books/:id` | Optional User (Guarded) | Returns book details; redirects to Contact Page if book belongs to another year. |
| `GET` | `/api/v1/books/:id/chapters` | Optional User (Guarded) | Returns chapter tree; redirects to Contact Page if book belongs to another year. |
| `GET` | `/api/v1/reader/progress` | User (Guarded) | Returns reading position (enforces Subject-Year guard). |
| `POST` | `/api/v1/reader/progress` | User (Guarded) | Saves page progression `{ bookId, currentPage, percent }` (enforces Subject-Year guard). |
| `GET` | `/api/v1/reader/bookmarks` | User (Guarded) | Retrieves user's bookmarks for a book (enforces Subject-Year guard). |
| `POST` | `/api/v1/reader/bookmarks` | User (Guarded) | Creates a bookmark `{ bookId, pageIndex, title }` (enforces Subject-Year guard). |
| `GET` | `/api/v1/reader/highlights` | User (Guarded) | Retrieves highlights and notes (enforces Subject-Year guard). |
| `POST` | `/api/v1/reader/highlights` | User (Guarded) | Creates highlight `{ bookId, pageIndex, textSnippet, color }` (enforces Subject-Year guard). |

---

## 7. Expo React Native Integration Contract

The mobile reader application authenticates through **Better Auth** (`/api/v1/auth/*`) using the `bearer()` plugin and sends the returned Bearer token to the API Gateway:

```typescript
// Mobile API Client Configuration (Better Auth Bearer Flow)
const API_BASE = 'https://api.foliopress.io/api/v1';

export async function signInWithBetterAuth(email: string, password: string) {
  const res = await fetch(`${API_BASE}/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error('Invalid email or password');

  // Better Auth bearer plugin issues the session token in the `set-auth-token` header
  const bearerToken = res.headers.get('set-auth-token');
  const data = await res.json();
  return { user: data.user, token: bearerToken };
}

export async function fetchBookChapterTree(bookId: string, bearerToken?: string) {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (bearerToken) {
    headers['Authorization'] = `Bearer ${bearerToken}`;
  }

  const res = await fetch(`${API_BASE}/books/${bookId}/chapters`, { headers });
  const json = await res.json();
  if (!json.success) throw new Error(json.error.message);
  return json.data; // Returns ChapterNode[]
}
```

### Entitlement Verification Flow
1. When a reader opens a book, the mobile app calls `GET /api/v1/books/:id`.
2. If `isPaid === false`, reading proceeds immediately.
3. If `isPaid === true`, the reader app verifies access by passing the Better Auth Bearer token (`Authorization: Bearer <token>`). The gateway validates the session via Better Auth and confirms an `ACTIVE` record in `entitlements`.
4. If entitled, a signed, short-lived PDF stream URL or chapter page tokens are delivered.

---

## 8. Hostinger Shared Hosting Deployment Runbook

Follow these exact steps to deploy the Node.js daemon and MySQL database on Hostinger Business Shared Hosting.

### 8.1 MySQL Setup on Hostinger cPanel
1. Navigate to **cPanel / Hostinger hPanel → Databases → MySQL Databases**.
2. Create database: `u123456789_foliopress`.
3. Create database user: `u123456789_folioadmin` with a strong 32-character password.
4. Add user to database and grant **ALL PRIVILEGES**.
5. Note the connection URI:
   ```env
   DATABASE_URL="mysql://u123456789_folioadmin:YourStrongPassword@127.0.0.1:3306/u123456789_foliopress"
   ```

### 8.2 Node.js Daemon Setup via cPanel
1. Open **cPanel → Software → Setup Node.js App**.
2. Click **Create Application**:
   - **Node.js version:** `20.x` or `22.x` (LTS).
   - **Application mode:** `Production`.
   - **Application root:** `foliopress-daemon` (directory under `/home/username/`).
   - **Application startup file:** `server.js` (or `dist/server.js`).
3. Click **Create**.
4. In the application environment variables section, set:
   ```env
   NODE_ENV=production
   PORT=4000
   DATABASE_URL="mysql://u123456789_folioadmin:YourStrongPassword@127.0.0.1:3306/u123456789_foliopress"
   DB_SERVICE_SECRET="<generate-32-byte-hex-secret>"
   BETTER_AUTH_SECRET="<generate-32-byte-hex-secret>"
   BETTER_AUTH_URL="https://api.foliopress.io"
   BETTER_AUTH_TRUSTED_ORIGINS="https://admin.foliopress.io,https://reader.foliopress.io"
   ```

### 8.3 Prisma Migration Execution
In the cPanel SSH terminal (or via Git deployment hook):
```bash
cd /home/username/foliopress-daemon
npm install
npx prisma generate
npx prisma migrate deploy
```

### 8.4 Verification
Test the Hostinger daemon health check:
```bash
curl -I https://api-node.yourdomain.com/health
# Expected: HTTP/2 200 OK
# Content-Type: application/json
```

---

## 9. Cloudflare Worker Deployment Runbook (`apps/api`)

### 9.1 Configuration (`apps/api/wrangler.jsonc`)
```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "foliopress-api-gateway",
  "main": "src/index.ts",
  "compatibility_date": "2024-11-01",
  "compatibility_flags": ["nodejs_compat"],
  "vars": {
    "ENVIRONMENT": "production",
    "API_VERSION": "v1",
    "DB_SERVICE_URL": "https://api-node.yourdomain.com",
    "AUTH_ALLOWED_ORIGINS": "https://admin.foliopress.io,https://reader.foliopress.io"
  }
}
```

### 9.2 Secrets Configuration
Execute via Wrangler CLI:
```bash
# Set mutual pre-shared secret (must match Hostinger DB_SERVICE_SECRET)
npx wrangler secret put DB_SERVICE_SECRET
```

### 9.3 Deploy
```bash
cd apps/api
npx wrangler deploy
```

---

## 10. Engineering Directives & Anti-Drift Rules for Future Agents

1. **Hierarchy Integrity:** NEVER introduce an `Author` model or a generic `Category` model. The taxonomic root is `Subject`, followed by `SubjectYear`.
2. **Composite Uniqueness:** Always preserve `@@unique([subjectId, year])` on `SubjectYear`.
3. **Cascade Integrity:** Deleting a `Book` must cascade-delete all its `Chapter`, `PdfFile`, `PdfProcessingJob`, and `Entitlement` records.
4. **Daemon Authentication:** Never bypass `X-Worker-Authorization: Bearer <SECRET>` when calling upstream Hostinger endpoints.
5. **Sole Auth Service:** Better Auth (`apps/database-service/src/auth.ts`) is the exclusive authentication service. Do NOT add parallel custom JWT/login handlers or hardcode demo tokens.
6. **Standardized Responses:** Every non-Better-Auth API response must strictly match the `{ success: true, data, meta }` or `{ success: false, error: { code, message } }` format.
7. **No Direct MySQL from Workers:** Never attempt to connect directly to MySQL from Cloudflare Workers without using the Hostinger Node.js daemon bridge.
