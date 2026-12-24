import { runIdempotent } from '../services/idempotency.js';
import { localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, classReviews, bookings, classSessions, classes, members, branches } from '../db/index.js';
import { eq, and, desc, avg, count } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember, rateLimiter } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';

// =============================================================================
// MEMBER REVIEWS ROUTES
// =============================================================================
// Class reviews for member-app
// Endpoints: /eligibility/:bookingId, POST /, PUT /:id, DELETE /:id,
//            /class/:classId, /my

const app = new Hono<{ Variables: MemberVariables }>();

// -----------------------------------------------------------------------------
// Hoisted Query Projections
// -----------------------------------------------------------------------------

const BOOKING_ELIGIBILITY_SELECT = {
  id: bookings.id,
  memberId: bookings.memberId,
  sessionId: bookings.sessionId,
  bookingStatus: bookings.bookingStatus,
  attendedAt: bookings.attendedAt,
  sessionDate: classSessions.sessionDate,
  sessionStatus: classSessions.sessionStatus,
  classId: classSessions.classId,
  className: classes.name,
};

const CLASS_REVIEW_ID_SELECT = {
  id: classReviews.id,
};

const BOOKING_CREATE_REVIEW_SELECT = {
  id: bookings.id,
  memberId: bookings.memberId,
  sessionId: bookings.sessionId,
  bookingStatus: bookings.bookingStatus,
  classId: classSessions.classId,
  instructorId: classSessions.instructorId,
  sessionStatus: classSessions.sessionStatus,
  sessionDate: classSessions.sessionDate,
  tenantId: classes.branchId, // Will get actual tenantId from class
};

const CLASS_REVIEW_INSERT_RETURNING = {
  id: classReviews.id,
  rating: classReviews.rating,
  comment: classReviews.comment,
  isAnonymous: classReviews.isAnonymous,
  createdAt: classReviews.createdAt,
};

const CLASS_REVIEW_OWNER_SELECT = {
  id: classReviews.id,
  memberId: classReviews.memberId,
  createdAt: classReviews.createdAt,
};

const CLASS_REVIEW_UPDATE_RETURNING = {
  id: classReviews.id,
  rating: classReviews.rating,
  comment: classReviews.comment,
  isAnonymous: classReviews.isAnonymous,
  updatedAt: classReviews.updatedAt,
};

const CLASS_INFO_SELECT = {
  id: classes.id,
  name: classes.name,
};

const CLASS_REVIEW_STATS_SELECT = {
  avgRating: avg(classReviews.rating),
  totalReviews: count(classReviews.id),
};

const CLASS_REVIEW_PUBLIC_LIST_SELECT = {
  id: classReviews.id,
  rating: classReviews.rating,
  comment: classReviews.comment,
  isAnonymous: classReviews.isAnonymous,
  createdAt: classReviews.createdAt,
  staffResponse: classReviews.staffResponse,
  staffResponseAt: classReviews.staffResponseAt,
  memberFullName: members.fullName,
};

const CLASS_REVIEW_TOTAL_COUNT_SELECT = {
  total: count(classReviews.id),
};

const CLASS_REVIEW_MY_LIST_SELECT = {
  id: classReviews.id,
  rating: classReviews.rating,
  comment: classReviews.comment,
  isAnonymous: classReviews.isAnonymous,
  status: classReviews.status,
  createdAt: classReviews.createdAt,
  updatedAt: classReviews.updatedAt,
  staffResponse: classReviews.staffResponse,
  staffResponseAt: classReviews.staffResponseAt,
  classId: classReviews.classId,
  className: classes.name,
  sessionId: classReviews.sessionId,
  sessionDate: classSessions.sessionDate,
};

// -----------------------------------------------------------------------------
// Validation Schemas
// -----------------------------------------------------------------------------

const createReviewSchema = z.preprocess(input => {
  if (input && typeof input === 'object' && !('bookingId' in input) && 'booking_id' in input) {
    return { ...input, bookingId: input.booking_id };
  }
  return input;
}, z.object({
  bookingId: z.string().uuid('請提供有效的預約 ID'),
  rating: z.number().int('評分必須是整數').min(1).max(5, '評分必須是 1-5'),
  comment: z.string().max(1000, '評論最多 1000 字').optional(),
  isAnonymous: z.boolean().default(false),
}));

const updateReviewSchema = z.object({
  rating: z.number().int('評分必須是整數').min(1).max(5, '評分必須是 1-5').optional(),
  comment: z.string().max(1000, '評論最多 1000 字').optional(),
  isAnonymous: z.boolean().optional(),
});

const classReviewsQuerySchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(50).default(10),
});

const myReviewsQuerySchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(50).default(10),
});

/** Why an attended booking cannot be reviewed yet or any more; null when it can. */
function reviewRefusal(booking: { sessionStatus: string | null; sessionDate: string }) {
  if (booking.sessionStatus !== 'COMPLETED') {
    return { code: 'SESSION_NOT_COMPLETED', reason: '課程尚未結束' };
  }
  const daysSinceSession = (Date.parse(localToday()) - Date.parse(booking.sessionDate)) / (1000 * 60 * 60 * 24);
  if (daysSinceSession > 7) {
    return { code: 'REVIEW_PERIOD_EXPIRED', reason: '評價期限已過（課程結束後 7 天內）', daysSinceSession };
  }
  return null;
}

// Apply auth middleware for all routes
app.use('*', memberAuthMiddleware);
app.use('*', requireMember);

// -----------------------------------------------------------------------------
// GET /api/member/reviews/eligibility/:bookingId - Check review eligibility
// -----------------------------------------------------------------------------

app.get('/eligibility/:bookingId', async (c) => {
  const memberInfo = c.get('member')!;
  const bookingId = c.req.param('bookingId');

  // Concurrently fetch booking with session info and check if already reviewed
  const [[booking], [existingReview]] = await Promise.all([
    db
      .select(BOOKING_ELIGIBILITY_SELECT)
      .from(bookings)
      .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
      .innerJoin(classes, eq(classSessions.classId, classes.id))
      .where(eq(bookings.id, bookingId))
      .limit(1),
    db
      .select({ id: classReviews.id, rating: classReviews.rating, comment: classReviews.comment })
      .from(classReviews)
      .where(eq(classReviews.bookingId, bookingId))
      .limit(1),
  ]);

  if (!booking) {
    return c.json({
      success: false,
      error: '預約不存在',
      code: 'BOOKING_NOT_FOUND',
    }, 404);
  }

  // Check ownership
  if (booking.memberId !== memberInfo.id) {
    return c.json({
      success: false,
      error: '無權限',
      code: 'FORBIDDEN',
    }, 403);
  }

  if (existingReview) {
    return c.json({
      success: true,
      data: {
        eligible: false,
        reason: '已評價過此課程',
        existingReviewId: existingReview.id, // read by app versions already installed
        existingReview,
      },
    });
  }

  // Check booking status - must have attended
  if (booking.bookingStatus !== 'ATTENDED') {
    return c.json({
      success: true,
      data: {
        eligible: false,
        reason: '只有已出席的課程才能評價',
        bookingStatus: booking.bookingStatus,
      },
    });
  }

  const refusal = reviewRefusal(booking);
  if (refusal) {
    const { code: _code, ...details } = refusal;
    return c.json({ success: true, data: { eligible: false, ...details } });
  }

  return c.json({
    success: true,
    data: {
      eligible: true,
      booking: {
        id: booking.id,
        classId: booking.classId,
        className: booking.className,
        sessionDate: booking.sessionDate,
      },
    },
  });
});

// -----------------------------------------------------------------------------
// POST /api/member/reviews - Create a review
// -----------------------------------------------------------------------------

app.post(
  '/',
  rateLimiter({
    windowMs: 60 * 1000,
    max: process.env.NODE_ENV === 'test' ? 100 : 5,
    message: '評價過於頻繁，請稍後再試',
  }),
  zValidator('json', createReviewSchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { bookingId, rating, comment, isAnonymous } = c.req.valid('json');

    return runIdempotent(c, 'member:' + memberInfo.id, c.req.valid('json'), async tx => {
      const [booking] = await tx.select(BOOKING_CREATE_REVIEW_SELECT).from(bookings)
        .innerJoin(classSessions, eq(bookings.sessionId, classSessions.id))
        .innerJoin(classes, eq(classes.id, classSessions.classId))
        .where(eq(bookings.id, bookingId)).for('no key update', { of: bookings });
      const [existingReview] = await tx.select(CLASS_REVIEW_ID_SELECT).from(classReviews)
        .where(eq(classReviews.bookingId, bookingId)).limit(1);

      if (!booking) {
        return c.json({
          success: false,
          error: '預約不存在',
          code: 'BOOKING_NOT_FOUND',
        }, 404);
      }

      if (booking.memberId !== memberInfo.id) {
        return c.json({
          success: false,
          error: '無權限',
          code: 'FORBIDDEN',
        }, 403);
      }

      if (booking.bookingStatus !== 'ATTENDED') {
        return c.json({
          success: false,
          error: '只有已出席的課程才能評價',
          code: 'NOT_ATTENDED',
        }, 400);
      }

      if (existingReview) {
        return c.json({
          success: false,
          error: '已評價過此課程',
          code: 'ALREADY_REVIEWED',
        }, 400);
      }

      const refusal = reviewRefusal(booking);
      if (refusal) {
        return c.json({ success: false, error: refusal.reason, code: refusal.code }, 400);
      }

      // Create review
      const [review] = await tx.insert(classReviews).values({
        memberId: memberInfo.id,
        classId: booking.classId,
        sessionId: booking.sessionId,
        bookingId,
        coachId: booking.instructorId,
        rating,
        comment: comment || null,
        isAnonymous,
        tenantId: memberInfo.tenantId,
      }).returning(CLASS_REVIEW_INSERT_RETURNING);

      return c.json({
        success: true,
        message: '評價已提交',
        data: {
          review: {
            id: review.id,
            rating: review.rating,
            comment: review.comment,
            isAnonymous: review.isAnonymous,
            createdAt: review.createdAt,
          },
        },
      }, 201);
    });
  }
);

// -----------------------------------------------------------------------------
// PUT /api/member/reviews/:id - Update a review
// -----------------------------------------------------------------------------

app.put(
  '/:id',
  zValidator('json', updateReviewSchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const reviewId = c.req.param('id');
    const updates = c.req.valid('json');

    // Get review
    const [review] = await db
      .select(CLASS_REVIEW_OWNER_SELECT)
      .from(classReviews)
      .where(eq(classReviews.id, reviewId))
      .limit(1);

    if (!review) {
      return c.json({
        success: false,
        error: '評價不存在',
        code: 'NOT_FOUND',
      }, 404);
    }

    if (review.memberId !== memberInfo.id) {
      return c.json({
        success: false,
        error: '無權限',
        code: 'FORBIDDEN',
      }, 403);
    }

    // Check if within edit period (e.g., 24 hours)
    const hoursSinceCreation = (Date.now() - new Date(review.createdAt!).getTime()) / (1000 * 60 * 60);
    if (hoursSinceCreation > 24) {
      return c.json({
        success: false,
        error: '已超過編輯期限（24 小時）',
        code: 'EDIT_PERIOD_EXPIRED',
        }, 400);
    }

    // Update review
    const [updatedReview] = await db.transaction(async tx => tx
      .update(classReviews)
      .set({
        ...updates,
        updatedAt: new Date(),
      })
      .where(eq(classReviews.id, reviewId))
      .returning(CLASS_REVIEW_UPDATE_RETURNING));

    return c.json({
      success: true,
      message: '評價已更新',
      data: {
        review: {
          id: updatedReview.id,
          rating: updatedReview.rating,
          comment: updatedReview.comment,
          isAnonymous: updatedReview.isAnonymous,
          updatedAt: updatedReview.updatedAt,
        },
      },
    });
  }
);

// -----------------------------------------------------------------------------
// DELETE /api/member/reviews/:id - Delete a review
// -----------------------------------------------------------------------------

app.delete('/:id', async (c) => {
  const memberInfo = c.get('member')!;
  const reviewId = c.req.param('id');

  // Fast-path: atomic delete with ownership check
  const [deletedReview] = await db.transaction(async tx => tx
    .delete(classReviews)
    .where(and(
      eq(classReviews.id, reviewId),
      eq(classReviews.memberId, memberInfo.id),
    ))
    .returning(CLASS_REVIEW_ID_SELECT));

  if (!deletedReview) {
    // Check if review exists to distinguish 403 vs 404
    const [existing] = await db
      .select(CLASS_REVIEW_ID_SELECT)
      .from(classReviews)
      .where(eq(classReviews.id, reviewId))
      .limit(1);

    if (existing) {
      return c.json({
        success: false,
        error: '無權限',
        code: 'FORBIDDEN',
      }, 403);
    }

    return c.json({
      success: false,
      error: '評價不存在',
      code: 'NOT_FOUND',
    }, 404);
  }

  return c.json({
    success: true,
    message: '評價已刪除',
  });
});

// -----------------------------------------------------------------------------
// GET /api/member/reviews/class/:classId - Get reviews for a class (public)
// -----------------------------------------------------------------------------

app.get(
  '/class/:classId',
  zValidator('query', classReviewsQuerySchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const classId = c.req.param('classId');
    const { page, limit } = c.req.valid('query');
    const offset = (page - 1) * limit;

    // Concurrently get class info, review stats, and reviews list.
    // The class must belong to the member's tenant (via its branch); another
    // tenant's class is reported as not found.
    const [[classInfo], [stats], reviews] = await Promise.all([
      db
        .select(CLASS_INFO_SELECT)
        .from(classes)
        .innerJoin(branches, eq(classes.branchId, branches.id))
        .where(and(eq(classes.id, classId), eq(branches.tenantId, memberInfo.tenantId)))
        .limit(1),
      db
        .select(CLASS_REVIEW_STATS_SELECT)
        .from(classReviews)
        .where(and(
          eq(classReviews.classId, classId),
          eq(classReviews.status, 'published'),
          eq(classReviews.isPublic, true),
        )),
      db
        .select(CLASS_REVIEW_PUBLIC_LIST_SELECT)
        .from(classReviews)
        .leftJoin(members, eq(classReviews.memberId, members.id))
        .where(and(
          eq(classReviews.classId, classId),
          eq(classReviews.status, 'published'),
          eq(classReviews.isPublic, true),
        ))
        .orderBy(desc(classReviews.createdAt))
        .limit(limit)
        .offset(offset),
    ]);

    if (!classInfo) {
      return c.json({
        success: false,
        error: '課程不存在',
        code: 'CLASS_NOT_FOUND',
      }, 404);
    }

    return c.json({
      success: true,
      data: {
        class: {
          id: classInfo.id,
          name: classInfo.name,
        },
        stats: {
          averageRating: stats.avgRating ? Number(stats.avgRating).toFixed(1) : null,
          totalReviews: Number(stats.totalReviews),
        },
        reviews: reviews.map(r => ({
          id: r.id,
          rating: r.rating,
          comment: r.comment,
          createdAt: r.createdAt,
          author: r.isAnonymous ? '匿名會員' : r.memberFullName,
          staffResponse: r.staffResponse ? {
            content: r.staffResponse,
            respondedAt: r.staffResponseAt,
          } : null,
        })),
        pagination: {
          total: Number(stats.totalReviews),
          page,
          limit,
          totalPages: Math.ceil(Number(stats.totalReviews) / limit),
        },
      },
    });
  }
);

// -----------------------------------------------------------------------------
// GET /api/member/reviews/my - Get member's own reviews
// -----------------------------------------------------------------------------

app.get(
  '/my',
  zValidator('query', myReviewsQuerySchema),
  async (c) => {
    const memberInfo = c.get('member')!;
    const { page, limit } = c.req.valid('query');
    const offset = (page - 1) * limit;

    // Concurrently get total count and reviews list
    const [[{ total }], reviews] = await Promise.all([
      db
        .select(CLASS_REVIEW_TOTAL_COUNT_SELECT)
        .from(classReviews)
        .where(eq(classReviews.memberId, memberInfo.id)),
      db
        .select(CLASS_REVIEW_MY_LIST_SELECT)
        .from(classReviews)
        .leftJoin(classes, eq(classReviews.classId, classes.id))
        .leftJoin(classSessions, eq(classReviews.sessionId, classSessions.id))
        .where(eq(classReviews.memberId, memberInfo.id))
        .orderBy(desc(classReviews.createdAt))
        .limit(limit)
        .offset(offset),
    ]);

    return c.json({
      success: true,
      data: {
        reviews: reviews.map(r => ({
          id: r.id,
          rating: r.rating,
          comment: r.comment,
          isAnonymous: r.isAnonymous,
          status: r.status,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          class: {
            id: r.classId,
            name: r.className,
          },
          session: r.sessionId ? {
            id: r.sessionId,
            date: r.sessionDate,
          } : null,
          staffResponse: r.staffResponse ? {
            content: r.staffResponse,
            respondedAt: r.staffResponseAt,
          } : null,
          // Check if within edit period
          canEdit: r.createdAt
            ? (Date.now() - new Date(r.createdAt).getTime()) / (1000 * 60 * 60) <= 24
            : false,
        })),
        pagination: {
          total: Number(total),
          page,
          limit,
          totalPages: Math.ceil(Number(total) / limit),
        },
      },
    });
  }
);

export default app;
