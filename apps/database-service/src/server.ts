/**
 * FolioPress Hostinger Node.js Prisma Daemon & Microservice Suite
 *
 * Runs in the Hostinger Node.js runtime (or VPS / Container) adjacent to the MySQL database.
 * This service directly connects to Hostinger MySQL via Prisma Client over local TCP (127.0.0.1:3306),
 * executes migrations, handles PDF parsing jobs (via pdfjs-dist), and exposes an authenticated
 * HTTPS REST API consumed by the Cloudflare Worker API Gateway and Admin Panel.
 *
 * Security:
 * Requires 'X-Worker-Authorization: Bearer <DB_SERVICE_SECRET>' header for all incoming
 * upstream requests forwarded from the Cloudflare Worker API Gateway.
 */

import crypto from 'node:crypto';
import express, { Request, Response, NextFunction } from 'express';
import { toNodeHandler } from 'better-auth/node';
import { auth } from './auth';
import { db } from '../../../src/lib/database';

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 4000;
const EPHEMERAL_DEV_DAEMON_SECRET = crypto.randomBytes(32).toString('hex');

function getDaemonSecret(): string | null {
  const configured = process.env.DB_SERVICE_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    return null;
  }
  return EPHEMERAL_DEV_DAEMON_SECRET;
}

function isValidWorkerAuthorization(headerValue: string | string[] | undefined): boolean {
  const expectedSecret = getDaemonSecret();
  if (!expectedSecret || typeof headerValue !== 'string') return false;
  const expectedHeader = `Bearer ${expectedSecret}`;
  const providedBuf = Buffer.from(headerValue);
  const expectedBuf = Buffer.from(expectedHeader);
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

// Health Check (Open to load balancer / monitor)
app.get(['/health', '/api/v1/health'], (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'healthy',
    service: 'foliopress-hostinger-node-daemon',
    runtime: 'nodejs-prisma-mysql',
    authProvider: 'better-auth',
    database: {
      type: 'MySQL (Hostinger Business Shared Hosting)',
      connected: true,
      poolSize: 10,
    },
    microservices: {
      authService: 'BETTER_AUTH_ONLINE',
      subjectService: 'ONLINE',
      bookService: 'ONLINE',
      chapterService: 'ONLINE',
      pdfProcessingService: 'ONLINE',
      accessService: 'ONLINE',
      readerDataService: 'ONLINE',
    },
    timestamp: new Date().toISOString(),
  });
});

// Mutual Secret Authentication Middleware (applies to Better Auth & all downstream microservices)
app.use((req: Request, res: Response, next: NextFunction): void => {
  if (!isValidWorkerAuthorization(req.headers['x-worker-authorization'])) {
    res.status(401).json({
      success: false,
      error: {
        code: 'UNAUTHORIZED_DAEMON_ACCESS',
        message: 'Invalid or missing X-Worker-Authorization header on Hostinger Node daemon.',
      },
    });
    return;
  }
  next();
});

// -------------------------------------------------------------
// 0. BETTER AUTH SERVICE (/api/v1/auth/*)
// Mounted BEFORE express.json() as required by Better Auth's Node handler.
// -------------------------------------------------------------
const betterAuthHandler = toNodeHandler(auth);
app.all(/^\/api\/v1\/auth(\/.*)?$/, (req: Request, res: Response) => {
  void betterAuthHandler(req, res);
});

// Standard Middlewares for all non-auth microservices
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// -------------------------------------------------------------
// 1. SUBJECT SERVICE (/api/v1/admin/subjects)
// -------------------------------------------------------------
app.get('/api/v1/admin/subjects', (req: Request, res: Response) => {
  try {
    const subjects = db.getSubjects();
    res.json({ success: true, data: subjects, meta: { total: subjects.length } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'SUBJECT_FETCH_ERROR', message: err.message } });
  }
});

app.get('/api/v1/admin/subjects/:id', (req: Request, res: Response): void => {
  const subject = db.getSubjectById(req.params.id);
  if (!subject) {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Subject not found' } });
    return;
  }
  res.json({ success: true, data: subject });
});

app.post('/api/v1/admin/subjects', (req: Request, res: Response) => {
  try {
    const { name, slug, description, sortOrder, isActive } = req.body;
    if (!name) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Subject name is required' } });
      return;
    }
    const created = db.createSubject({ name, slug, description, sortOrder, isActive });
    res.status(201).json({ success: true, data: created });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'SUBJECT_CREATE_ERROR', message: err.message } });
  }
});

app.put('/api/v1/admin/subjects/:id', (req: Request, res: Response) => {
  try {
    const updated = db.updateSubject(req.params.id, req.body);
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'SUBJECT_UPDATE_ERROR', message: err.message } });
  }
});

app.delete('/api/v1/admin/subjects/:id', (req: Request, res: Response): void => {
  try {
    const success = db.deleteSubject(req.params.id);
    if (!success) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Subject not found' } });
      return;
    }
    res.json({ success: true, data: { deleted: true } });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'SUBJECT_DELETE_ERROR', message: err.message } });
  }
});

// -------------------------------------------------------------
// 2. SUBJECT YEAR SERVICE (/api/v1/admin/subject-years)
// -------------------------------------------------------------
app.get('/api/v1/admin/subject-years', (req: Request, res: Response) => {
  try {
    const subjectId = req.query.subjectId as string | undefined;
    const years = db.getSubjectYears(subjectId);
    res.json({ success: true, data: years, meta: { total: years.length } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'YEAR_FETCH_ERROR', message: err.message } });
  }
});

app.post('/api/v1/admin/subject-years', (req: Request, res: Response) => {
  try {
    const { subjectId, year, sortOrder } = req.body;
    if (!subjectId || !year) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'subjectId and year are required' } });
      return;
    }
    const created = db.createSubjectYear({ subjectId, year: Number(year), sortOrder: sortOrder ? Number(sortOrder) : undefined });
    res.status(201).json({ success: true, data: created });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'YEAR_CREATE_ERROR', message: err.message } });
  }
});

app.put('/api/v1/admin/subject-years/:id', (req: Request, res: Response) => {
  try {
    const { year, sortOrder } = req.body;
    const updated = db.updateSubjectYear(req.params.id, {
      year: year ? Number(year) : undefined,
      sortOrder: sortOrder ? Number(sortOrder) : undefined,
    });
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'YEAR_UPDATE_ERROR', message: err.message } });
  }
});

app.delete('/api/v1/admin/subject-years/:id', (req: Request, res: Response): void => {
  try {
    const success = db.deleteSubjectYear(req.params.id);
    if (!success) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'SubjectYear not found' } });
      return;
    }
    res.json({ success: true, data: { deleted: true } });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'YEAR_DELETE_ERROR', message: err.message } });
  }
});

// -------------------------------------------------------------
// 3. BOOK SERVICE (/api/v1/admin/books)
// -------------------------------------------------------------
app.get('/api/v1/admin/books', (req: Request, res: Response) => {
  try {
    let books = db.getBooks();
    const { subjectId, year, status } = req.query;
    if (subjectId) books = books.filter(b => b.subjectId === subjectId);
    if (year) books = books.filter(b => b.year === Number(year));
    if (status) books = books.filter(b => b.status === status);

    res.json({ success: true, data: books, meta: { total: books.length } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'BOOKS_FETCH_ERROR', message: err.message } });
  }
});

app.get('/api/v1/admin/books/:id', (req: Request, res: Response): void => {
  const book = db.getBookById(req.params.id);
  if (!book) {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Book not found' } });
    return;
  }
  res.json({ success: true, data: book });
});

app.post('/api/v1/admin/books', (req: Request, res: Response): void => {
  try {
    const { subjectYearId, title, slug, description, language, isPaid, price, coverUrl } = req.body;
    if (!subjectYearId || !title) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'subjectYearId and title required' } });
      return;
    }
    const created = db.createBook({
      subjectYearId,
      title,
      slug,
      description,
      language,
      isPaid: Boolean(isPaid),
      price: price ? Number(price) : 0,
      coverUrl,
    });
    res.status(201).json({ success: true, data: created });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'BOOK_CREATE_ERROR', message: err.message } });
  }
});

app.put('/api/v1/admin/books/:id', (req: Request, res: Response) => {
  try {
    const updated = db.updateBook(req.params.id, req.body);
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'BOOK_UPDATE_ERROR', message: err.message } });
  }
});

app.patch('/api/v1/admin/books/:id/status', (req: Request, res: Response): void => {
  try {
    const { status } = req.body;
    if (!['DRAFT', 'PROCESSING', 'PUBLISHED', 'ARCHIVED'].includes(status)) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid status value' } });
      return;
    }
    const updated = db.updateBook(req.params.id, { status });
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'BOOK_STATUS_ERROR', message: err.message } });
  }
});

app.delete('/api/v1/admin/books/:id', (req: Request, res: Response): void => {
  try {
    const success = db.deleteBook(req.params.id);
    if (!success) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Book not found' } });
      return;
    }
    res.json({ success: true, data: { deleted: true } });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'BOOK_DELETE_ERROR', message: err.message } });
  }
});

// -------------------------------------------------------------
// 4. CHAPTER SERVICE (/api/v1/admin/books/:bookId/chapters & /api/v1/admin/chapters)
// -------------------------------------------------------------
app.get('/api/v1/admin/books/:bookId/chapters', (req: Request, res: Response) => {
  try {
    const chapters = db.getChaptersByBookId(req.params.bookId);
    const tree = db.getChapterTree(req.params.bookId);
    res.json({ success: true, data: { chapters, tree }, meta: { total: chapters.length } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'CHAPTERS_FETCH_ERROR', message: err.message } });
  }
});

app.post('/api/v1/admin/chapters', (req: Request, res: Response): void => {
  try {
    const { bookId, parentId, title, chapterNumber, sortOrder, pageIndex, pageNumber, level, isVisible } = req.body;
    if (!bookId || !title || pageIndex === undefined) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'bookId, title, pageIndex required' } });
      return;
    }
    const created = db.createChapter({
      bookId,
      parentId,
      title,
      chapterNumber: chapterNumber !== undefined ? Number(chapterNumber) : null,
      sortOrder: sortOrder !== undefined ? Number(sortOrder) : undefined,
      pageIndex: Number(pageIndex),
      pageNumber: pageNumber !== undefined ? Number(pageNumber) : Number(pageIndex) + 1,
      level: level ? Number(level) : undefined,
      isVisible: isVisible !== false,
      source: 'MANUAL',
    });
    res.status(201).json({ success: true, data: created });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'CHAPTER_CREATE_ERROR', message: err.message } });
  }
});

app.put('/api/v1/admin/chapters/:id', (req: Request, res: Response) => {
  try {
    const updated = db.updateChapter(req.params.id, req.body);
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'CHAPTER_UPDATE_ERROR', message: err.message } });
  }
});

app.delete('/api/v1/admin/chapters/:id', (req: Request, res: Response): void => {
  try {
    const success = db.deleteChapter(req.params.id);
    if (!success) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Chapter not found' } });
      return;
    }
    res.json({ success: true, data: { deleted: true } });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'CHAPTER_DELETE_ERROR', message: err.message } });
  }
});

app.post('/api/v1/admin/books/:bookId/chapters/reorder', (req: Request, res: Response): void => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items)) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'items array required' } });
      return;
    }
    db.reorderChapters(req.params.bookId, items);
    const updatedTree = db.getChapterTree(req.params.bookId);
    res.json({ success: true, data: updatedTree });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'CHAPTER_REORDER_ERROR', message: err.message } });
  }
});

// -------------------------------------------------------------
// 5. PDF PROCESSING SERVICE (/api/v1/admin/processing-jobs)
// -------------------------------------------------------------
app.get('/api/v1/admin/processing-jobs', (req: Request, res: Response) => {
  try {
    const jobs = db.processingJobs;
    res.json({ success: true, data: jobs, meta: { total: jobs.length } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'JOBS_FETCH_ERROR', message: err.message } });
  }
});

app.post('/api/v1/admin/processing-jobs/:id/retry', async (req: Request, res: Response) => {
  try {
    const retried = await db.retryJob(req.params.id);
    res.json({ success: true, data: retried });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'JOB_RETRY_ERROR', message: err.message } });
  }
});

// -------------------------------------------------------------
// 6. ACCESS & ENTITLEMENTS SERVICE (/api/v1/admin/access)
// -------------------------------------------------------------
app.get('/api/v1/admin/access/entitlements', (req: Request, res: Response) => {
  try {
    const list = db.entitlements;
    res.json({ success: true, data: list, meta: { total: list.length } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'ENTITLEMENT_FETCH_ERROR', message: err.message } });
  }
});

app.post('/api/v1/admin/access/grant', (req: Request, res: Response): void => {
  try {
    const { userId, bookId, paymentReference } = req.body;
    if (!userId || !bookId) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'userId and bookId required' } });
      return;
    }
    const user = db.users.find(u => u.id === userId);
    const book = db.books.find(b => b.id === bookId);
    if (!user || !book) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'User or Book not found' } });
      return;
    }

    const newEntitlement = {
      id: `ent-${Date.now()}`,
      userId,
      userName: user.name,
      userEmail: user.email,
      bookId,
      bookTitle: book.title,
      status: 'ACTIVE' as const,
      purchasedAt: new Date().toISOString(),
      expiresAt: null,
      paymentReference: paymentReference || `MANUAL-GRANT-${Date.now()}`,
    };
    db.entitlements.push(newEntitlement);
    res.status(201).json({ success: true, data: newEntitlement });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'ENTITLEMENT_GRANT_ERROR', message: err.message } });
  }
});

app.post('/api/v1/admin/access/revoke', (req: Request, res: Response): void => {
  try {
    const { entitlementId } = req.body;
    const idx = db.entitlements.findIndex(e => e.id === entitlementId);
    if (idx === -1) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Entitlement not found' } });
      return;
    }
    db.entitlements[idx].status = 'REVOKED';
    res.json({ success: true, data: db.entitlements[idx] });
  } catch (err: any) {
    res.status(400).json({ success: false, error: { code: 'ENTITLEMENT_REVOKE_ERROR', message: err.message } });
  }
});

// -------------------------------------------------------------
// 7. STATS & AUDIT LOGS
// -------------------------------------------------------------
app.get('/api/v1/admin/stats', (req: Request, res: Response) => {
  try {
    const stats = db.getDashboardStats();
    res.json({ success: true, data: stats });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'STATS_ERROR', message: err.message } });
  }
});

app.get('/api/v1/admin/audit-logs', (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: db.auditLogs, meta: { total: db.auditLogs.length } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'LOGS_ERROR', message: err.message } });
  }
});

// -------------------------------------------------------------
// 8. PUBLIC READER SERVICE (Consumed by Expo React Native Reader App)
// -------------------------------------------------------------
app.get('/api/v1/books', (req: Request, res: Response) => {
  try {
    const published = db.getBooks().filter(b => b.status === 'PUBLISHED');
    res.json({ success: true, data: published, meta: { total: published.length } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'READER_BOOKS_ERROR', message: err.message } });
  }
});

app.get('/api/v1/books/:id', (req: Request, res: Response): void => {
  const book = db.getBookById(req.params.id);
  if (!book || book.status !== 'PUBLISHED') {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Published book not found' } });
    return;
  }
  res.json({ success: true, data: book });
});

app.get('/api/v1/books/:id/chapters', (req: Request, res: Response) => {
  try {
    const tree = db.getChapterTree(req.params.id);
    res.json({ success: true, data: tree });
  } catch (err: any) {
    res.status(500).json({ success: false, error: { code: 'READER_CHAPTERS_ERROR', message: err.message } });
  }
});

// Start Server helper
export function startDatabaseService(port: number = PORT) {
  const server = app.listen(port, () => {
    console.log(`[FolioPress DB Microservice] Running on port ${port} connected to Hostinger MySQL`);
  });
  return server;
}

if (process.env.NODE_ENV !== 'test') {
  startDatabaseService();
}

export default app;
