/**
 * Tests for useReviews composable
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Create mock state storage
const stateStore = new Map<string, { value: unknown }>()

// Mock Nuxt composables
vi.stubGlobal('useState', (key: string, init?: () => unknown) => {
  if (!stateStore.has(key)) {
    stateStore.set(key, { value: init ? init() : undefined })
  }
  return stateStore.get(key)!
})

vi.stubGlobal('computed', (getter: () => unknown) => ({
  get value() {
    return getter()
  },
}))

vi.stubGlobal('useRuntimeConfig', () => ({
  public: {
    apiBaseUrl: 'http://localhost:8056',
  },
}))

// Mock $fetch
const mockFetch = vi.fn()
vi.stubGlobal('$fetch', mockFetch)
const queueSubmitReview = vi.fn().mockResolvedValue('queued')
vi.stubGlobal('useOfflineSync', () => ({ queueSubmitReview }))

// Mock useMemberAuth
vi.stubGlobal('useMemberAuth', () => ({
  getAuthHeader: () => ({ 'X-Member-Token': 'mock-token' }),
}))

// Import after mocks
import { useReviews, type Review } from './useReviews'

describe('useReviews', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stateStore.clear()
  })

  describe('checkEligibility', () => {
    it('should return eligibility data on success', async () => {
      const { checkEligibility } = useReviews()

      mockFetch.mockResolvedValueOnce({
        success: true,
        data: {
          eligible: false,
          reason: '已評價過此課程',
          existingReview: { id: 'review-1', rating: 4, comment: '很棒' },
        },
      })

      const result = await checkEligibility('booking-123')

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/reviews/eligibility/booking-123',
        { headers: { 'X-Member-Token': 'mock-token' } }
      )
      expect(result).toMatchObject({
        can_review: false,
        reason: '已評價過此課程',
        existing_review: { id: 'review-1', rating: 4, comment: '很棒' },
      })
    })

    it('should return default eligibility on error', async () => {
      const { checkEligibility } = useReviews()

      mockFetch.mockRejectedValueOnce(new Error('Network error'))

      const result = await checkEligibility('booking-123')

      expect(result.can_review).toBe(false)
      expect(result.reason).toBe('無法確認評價資格')
    })
  })

  describe('submitReview', () => {
    it('should submit review successfully', async () => {
      const { submitReview } = useReviews()

      mockFetch.mockResolvedValueOnce({
        success: true,
        message: '評價已提交',
        data: { review: { id: 'review-123' } },
      })

      const result = await submitReview({
        booking_id: 'booking-123',
        rating: 5,
        comment: 'Great class!',
      })

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/reviews',
        {
          method: 'POST',
          headers: { 'X-Member-Token': 'mock-token', 'Idempotency-Key': expect.any(String) },
          body: {
            bookingId: 'booking-123',
            rating: 5,
            comment: 'Great class!',
          },
        }
      )
      expect(result.success).toBe(true)
      expect(result.review_id).toBe('review-123')
    })

    it('should handle submit error', async () => {
      const { submitReview } = useReviews()

      mockFetch.mockRejectedValueOnce({
        status: 400, data: { message: '已經評價過了' },
      })

      const result = await submitReview({
        booking_id: 'booking-123',
        rating: 5,
      })

      expect(result.success).toBe(false)
      expect(result.message).toBe('已經評價過了')
      expect(queueSubmitReview).not.toHaveBeenCalled()
    })

    it('queues the review under the same idempotency key when the network fails', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'))
      const payload = { booking_id: 'booking-123', rating: 5 }

      const result = await useReviews().submitReview(payload)

      expect(result).toEqual({ success: true, message: '評價已排入待同步清單' })
      expect(queueSubmitReview).toHaveBeenCalledWith(payload, mockFetch.mock.calls[0]![1].headers['Idempotency-Key'])
    })
  })

  describe('updateReview', () => {
    it('should update review successfully', async () => {
      const { updateReview } = useReviews()

      mockFetch.mockResolvedValueOnce({
        success: true,
        message: '評價已更新',
      })

      const result = await updateReview('review-123', 4, 'Updated comment')

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/member/reviews/review-123',
        {
          method: 'PUT',
          headers: { 'X-Member-Token': 'mock-token' },
          body: { rating: 4, comment: 'Updated comment' },
        }
      )
      expect(result.success).toBe(true)
    })

    it('should handle update error', async () => {
      const { updateReview } = useReviews()

      mockFetch.mockRejectedValueOnce(new Error('Network error'))

      const result = await updateReview('review-123', 4)

      expect(result.success).toBe(false)
      // extractErrorMessage returns the Error message when available
      expect(result.message).toBe('Network error')
    })
  })

  describe('deleteReview', () => {
    it('should delete review and update local state', async () => {
      const { deleteReview, myReviews } = useReviews()

      // Set up initial state
      myReviews.value = [
        { id: 'review-123', rating: 5 } as Review,
        { id: 'review-456', rating: 4 } as Review,
      ]

      mockFetch.mockResolvedValueOnce({
        success: true,
        message: '評價已刪除',
      })

      const result = await deleteReview('review-123')

      expect(result.success).toBe(true)
      expect(myReviews.value).toHaveLength(1)
      expect(myReviews.value[0]!.id).toBe('review-456')
    })

    it('should not update local state on failed delete', async () => {
      const { deleteReview, myReviews } = useReviews()

      myReviews.value = [{ id: 'review-123', rating: 5 } as Review]

      mockFetch.mockResolvedValueOnce({
        success: false,
        message: '無法刪除',
      })

      const result = await deleteReview('review-123')

      expect(result.success).toBe(false)
      expect(myReviews.value).toHaveLength(1)
    })
  })

  describe('formatRatingStars', () => {
    it('should format 5 stars correctly', () => {
      const { formatRatingStars } = useReviews()
      expect(formatRatingStars(5)).toBe('★★★★★')
    })

    it('should format 3 stars correctly', () => {
      const { formatRatingStars } = useReviews()
      expect(formatRatingStars(3)).toBe('★★★☆☆')
    })

    it('should format 1 star correctly', () => {
      const { formatRatingStars } = useReviews()
      expect(formatRatingStars(1)).toBe('★☆☆☆☆')
    })

    it('should format 0 stars correctly', () => {
      const { formatRatingStars } = useReviews()
      expect(formatRatingStars(0)).toBe('☆☆☆☆☆')
    })
  })

  describe('getRatingLabel', () => {
    it('should return correct label for rating 5', () => {
      const { getRatingLabel } = useReviews()
      expect(getRatingLabel(5)).toBe('非常滿意')
    })

    it('should return correct label for rating 4', () => {
      const { getRatingLabel } = useReviews()
      expect(getRatingLabel(4)).toBe('滿意')
    })

    it('should return correct label for rating 3', () => {
      const { getRatingLabel } = useReviews()
      expect(getRatingLabel(3)).toBe('普通')
    })

    it('should return correct label for rating 2', () => {
      const { getRatingLabel } = useReviews()
      expect(getRatingLabel(2)).toBe('不滿意')
    })

    it('should return correct label for rating 1', () => {
      const { getRatingLabel } = useReviews()
      expect(getRatingLabel(1)).toBe('非常不滿意')
    })

    it('should return empty string for invalid rating', () => {
      const { getRatingLabel } = useReviews()
      expect(getRatingLabel(0)).toBe('')
      expect(getRatingLabel(6)).toBe('')
    })
  })

  describe('formatReviewDate', () => {
    it('should return "今天" for today', () => {
      const { formatReviewDate } = useReviews()
      const today = new Date().toISOString()
      expect(formatReviewDate(today)).toBe('今天')
    })

    it('should return "昨天" for yesterday', () => {
      const { formatReviewDate } = useReviews()
      const yesterday = new Date()
      yesterday.setDate(yesterday.getDate() - 1)
      expect(formatReviewDate(yesterday.toISOString())).toBe('昨天')
    })

    it('should return "X 天前" for 2-6 days ago', () => {
      const { formatReviewDate } = useReviews()
      const threeDaysAgo = new Date()
      threeDaysAgo.setDate(threeDaysAgo.getDate() - 3)
      expect(formatReviewDate(threeDaysAgo.toISOString())).toBe('3 天前')
    })

    it('should return "X 週前" for 7-29 days ago', () => {
      const { formatReviewDate } = useReviews()
      const twoWeeksAgo = new Date()
      twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14)
      expect(formatReviewDate(twoWeeksAgo.toISOString())).toBe('2 週前')
    })

    it('should return formatted date for 30+ days ago', () => {
      const { formatReviewDate } = useReviews()
      const oldDate = new Date('2023-06-15')
      const result = formatReviewDate(oldDate.toISOString())
      expect(result).toMatch(/\d+/)
    })
  })
})
