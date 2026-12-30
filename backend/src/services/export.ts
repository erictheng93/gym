import { z } from 'zod';
import { localToday } from '../utils/report-dates.js';
// =============================================================================
// EXPORT SERVICE
// =============================================================================
// Generates CSV and Excel files for data export

// Query one extra row so oversized exports are rejected instead of silently truncated.
export const EXPORT_ROW_LIMIT = 50_000;

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

// An absent selection exports the complete filtered list.
export const exportIds = z.string().transform(value => value.split(',')).pipe(z.array(z.uuid()).max(100)).optional();

export interface ExportColumn {
  header: string;    // Display name (e.g., Chinese label)
  key: string;       // Data key
  width?: number;    // Column width (default: 15)
}

export interface ExportResult {
  success: boolean;
  buffer?: Buffer;
  error?: string;
}

// -----------------------------------------------------------------------------
// Excel Generation
// -----------------------------------------------------------------------------

/**
 * Generate Excel file from data
 */
export async function generateExcel(
  columns: ExportColumn[],
  data: Record<string, unknown>[],
  sheetName: string = 'Sheet1'
): Promise<ExportResult> {
  try {
    // Dynamic import to avoid build-time dependency issues
    const { default: ExcelJS } = await import('exceljs');

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Gym Nexus';
    workbook.created = new Date();

    const worksheet = workbook.addWorksheet(sheetName);

    // Set up columns
    worksheet.columns = columns.map(col => ({
      header: col.header,
      key: col.key,
      width: col.width || 15,
    }));

    // Style header row
    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF10B981' }, // Green color matching the app theme
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

    // Add data rows
    const colCount = columns.length;
    for (let r = 0; r < data.length; r++) {
      const row = data[r];
      const rowValues = new Array(colCount);
      for (let c = 0; c < colCount; c++) {
        rowValues[c] = formatCellValue(row[columns[c].key]);
      }
      worksheet.addRow(rowValues);
    }

    // Auto-filter
    worksheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columns.length },
    };

    // Generate buffer
    const buffer = await workbook.xlsx.writeBuffer();

    return { success: true, buffer: Buffer.from(buffer) };

  } catch (error) {
    console.error('[ExportService] Excel generation error:', error);
    return { success: false, error: '匯出失敗' };
  }
}

// -----------------------------------------------------------------------------
// CSV Generation
// -----------------------------------------------------------------------------

/**
 * Generate CSV file from data
 */
export function generateCsv(
  columns: ExportColumn[],
  data: Record<string, unknown>[]
): ExportResult {
  try {
    const colCount = columns.length;
    const rowCount = data.length;
    const rows: string[] = new Array(rowCount + 1);

    // Header row
    const headerParts = new Array(colCount);
    for (let c = 0; c < colCount; c++) {
      headerParts[c] = escapeCSVField(neutralizeFormula(columns[c].header));
    }
    rows[0] = headerParts.join(',');

    // Data rows
    for (let r = 0; r < rowCount; r++) {
      const row = data[r];
      const cellValues = new Array(colCount);
      for (let c = 0; c < colCount; c++) {
        const value = formatCellValue(row[columns[c].key]);
        // Only strings can carry formulas; real numbers stay untouched
        cellValues[c] = escapeCSVField(
          typeof value === 'string' ? neutralizeFormula(value) : String(value ?? ''),
        );
      }
      rows[r + 1] = cellValues.join(',');
    }

    // Add BOM for UTF-8 encoding (helps with Excel opening)
    const csvContent = '\ufeff' + rows.join('\r\n');
    const buffer = Buffer.from(csvContent, 'utf-8');

    return { success: true, buffer };

  } catch (error) {
    console.error('[ExportService] CSV generation error:', error);
    return { success: false, error: '匯出失敗' };
  }
}

// -----------------------------------------------------------------------------
// Helper Functions
// -----------------------------------------------------------------------------

const CSV_SPECIAL_CHARS = /[",\r\n]/;

const CSV_FORMULA_TRIGGER = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;

/**
 * Prefix cells that spreadsheets would evaluate as formulas (CSV injection)
 */
function neutralizeFormula(value: string): string {
  return CSV_FORMULA_TRIGGER.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value;
}

/**
 * Escape CSV field value
 */
function escapeCSVField(value: string): string {
  if (CSV_SPECIAL_CHARS.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Format cell value for export
 */
function formatCellValue(value: unknown): string | number | null {
  if (value === null || value === undefined) {
    return '';
  }
  if (value instanceof Date) {
    return localToday(value);
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    return value;
  }
  return String(value);
}

// -----------------------------------------------------------------------------
// Column Definitions
// -----------------------------------------------------------------------------

/**
 * Payroll export columns
 */
export const payrollColumns: ExportColumn[] = [
  { header: '員工編號', key: 'employeeCode', width: 12 },
  { header: '員工姓名', key: 'employeeName', width: 15 },
  { header: '職稱', key: 'jobTitle', width: 15 },
  { header: '分店', key: 'branchName', width: 15 },
  { header: '薪資期間', key: 'period', width: 12 },
  { header: '出勤天數', key: 'workDays', width: 10 },
  { header: '各假別天數', key: 'leaveDays', width: 25 },
  { header: '底薪', key: 'baseSalary', width: 12 },
  { header: '加班時數', key: 'overtimeHours', width: 10 },
  { header: '加班費', key: 'overtimePay', width: 12 },
  { header: '抽成', key: 'commission', width: 12 },
  { header: '獎金', key: 'bonus', width: 12 },
  { header: '扣款', key: 'deductions', width: 12 },
  { header: '實發薪資', key: 'netSalary', width: 12 },
  { header: '狀態', key: 'status', width: 10 },
];

/**
 * Revenue report export columns
 */
export const revenueColumns: ExportColumn[] = [
  { header: '日期', key: 'date', width: 12 },
  { header: '分店名稱', key: 'branchName', width: 15 },
  { header: '總收入', key: 'total', width: 12 },
];

/**
 * Member growth export columns
 */
export const memberGrowthColumns: ExportColumn[] = [
  { header: '月份', key: 'month', width: 12 },
  { header: '新增會員數', key: 'count', width: 12 },
];

/**
 * Contract expiry export columns
 */
export const contractExpiryColumns: ExportColumn[] = [
  { header: '合約編號', key: 'contractNo', width: 15 },
  { header: '會員姓名', key: 'memberName', width: 15 },
  { header: '會員編號', key: 'memberCode', width: 12 },
  { header: '聯絡電話', key: 'memberPhone', width: 15 },
  { header: '分店', key: 'branchName', width: 15 },
  { header: '到期日／可退費至', key: 'endDate', width: 18 },
  { header: '剩餘天數', key: 'daysUntilExpiry', width: 10 },
  { header: '合約狀態', key: 'status', width: 12 },
];

/**
 * Member activity export columns
 */
export const memberActivityColumns: ExportColumn[] = [
  { header: '日期', key: 'date', width: 12 },
  { header: '入場次數', key: 'count', width: 12 },
];

/**
 * Branch performance report export columns
 */
export const branchPerformanceColumns: ExportColumn[] = [
  { header: '分店名稱', key: 'branchName', width: 18 },
  { header: '營收', key: 'revenue', width: 15 },
  { header: '上期營收', key: 'previousRevenue', width: 15 },
  { header: '營收成長率', key: 'revenueGrowth', width: 12 },
  { header: '新增會員', key: 'newMembers', width: 12 },
  { header: '入場次數', key: 'checkIns', width: 12 },
  { header: '有效合約數', key: 'activeContracts', width: 12 },
];

/**
 * Coach performance report export columns
 */
export const coachPerformanceColumns: ExportColumn[] = [
  { header: '教練姓名', key: 'coachName', width: 15 },
  { header: '員工編號', key: 'coachCode', width: 12 },
  { header: '分店', key: 'branchName', width: 15 },
  { header: '授課堂數', key: 'classesTaught', width: 12 },
  { header: '學員數', key: 'totalStudents', width: 12 },
  { header: '滿意度', key: 'satisfactionRating', width: 10 },
  { header: '評價數', key: 'reviewCount', width: 10 },
  { header: '出席率', key: 'attendanceRate', width: 10 },
];

/**
 * Recognised lesson revenue export columns
 */
export const lessonRevenueColumns: ExportColumn[] = [
  { header: '上課日期', key: 'date', width: 12 },
  { header: '開始時間', key: 'startTime', width: 10 },
  { header: '會員姓名', key: 'memberName', width: 15 },
  { header: '會員編號', key: 'memberCode', width: 12 },
  { header: '教練', key: 'coachName', width: 15 },
  { header: '上課分店', key: 'branchName', width: 15 },
  { header: '課別', key: 'lessonType', width: 15 },
  { header: '合約編號', key: 'contractNo', width: 15 },
  { header: '單價', key: 'unitPrice', width: 12 },
  { header: '認列金額', key: 'amount', width: 12 },
];

/**
 * Members list export columns
 */
export const membersColumns: ExportColumn[] = [
  { header: '會員編號', key: 'memberCode', width: 12 },
  { header: '會員姓名', key: 'fullName', width: 15 },
  { header: '電話', key: 'phone', width: 15 },
  { header: 'Email', key: 'email', width: 25 },
  { header: '性別', key: 'gender', width: 8 },
  { header: '狀態', key: 'status', width: 10 },
  { header: '加入日期', key: 'joinDate', width: 12 },
  { header: '分店', key: 'branchName', width: 15 },
];

/**
 * Contracts list export columns
 */
export const contractsColumns: ExportColumn[] = [
  { header: '合約編號', key: 'contractNo', width: 15 },
  { header: '會員姓名', key: 'memberName', width: 15 },
  { header: '會員編號', key: 'memberCode', width: 12 },
  { header: '方案名稱', key: 'planName', width: 20 },
  { header: '合約狀態', key: 'status', width: 12 },
  { header: '開始日期', key: 'startDate', width: 12 },
  { header: '結束日期／可退費至', key: 'endDate', width: 18 },
  { header: '合約金額', key: 'totalAmount', width: 12 },
  { header: '付款狀態', key: 'paymentStatus', width: 12 },
];

/**
 * Payments list export columns
 */
export const paymentsColumns: ExportColumn[] = [
  { header: '收據編號', key: 'receiptNo', width: 15 },
  { header: '會員姓名', key: 'memberName', width: 15 },
  { header: '會員編號', key: 'memberCode', width: 12 },
  { header: '金額', key: 'amount', width: 12 },
  { header: '付款方式', key: 'paymentMethod', width: 12 },
  { header: '付款日期', key: 'paymentDate', width: 12 },
  { header: '類型', key: 'type', width: 10 },
];

/**
 * Income and expense export columns
 */
export const ledgerColumns: ExportColumn[] = [
  { header: '日期', key: 'entryDate', width: 12 },
  { header: '分店', key: 'branchName', width: 15 },
  { header: '收支', key: 'direction', width: 10 },
  { header: '分類', key: 'category', width: 12 },
  { header: '說明', key: 'description', width: 30 },
  { header: '合約編號', key: 'contractNo', width: 15 },
  { header: '會員姓名', key: 'memberName', width: 15 },
  { header: '金額', key: 'amount', width: 12 },
  { header: '付款方式', key: 'paymentMethod', width: 12 },
  { header: '狀態', key: 'status', width: 10 },
  { header: '作廢原因', key: 'voidReason', width: 20 },
];

// -----------------------------------------------------------------------------
// Translation Helpers
// -----------------------------------------------------------------------------

const STATUS_MAP: Record<string, string> = {
  ACTIVE: '有效',
  EXPIRED: '已過期',
  SUSPENDED: '已停權',
  BANNED: '已封鎖',
  INACTIVE: '未啟用',
  DRAFT: '草稿',
  PAUSED: '暫停中',
  CANCELLED: '已取消',
  TRANSFERRED: '已轉讓',
  PENDING: '待審核',
  APPROVED: '已核准',
  PAID: '已發放',
  UNPAID: '未付款',
  PARTIAL: '部分付款',
  REFUNDED: '已退款',
  SETTLED: '已結清',
};

const PAYMENT_METHOD_MAP: Record<string, string> = {
  CASH: '現金',
  CREDIT_CARD: '信用卡',
  DEBIT_CARD: '金融卡',
  BANK_TRANSFER: '銀行轉帳',
  LINE_PAY: 'LINE Pay',
  OTHER: '其他',
};

const PAYMENT_TYPE_MAP: Record<string, string> = {
  INCOME: '收入',
  REFUND: '退款',
};

/** Directions, categories and statuses of the ledger; the keys do not overlap. */
const LEDGER_MAP: Record<string, string> = {
  INCOME: '收入',
  EXPENSE: '支出',
  REFUND: '退款',
  CONTRACT_PAYMENT: '合約收款',
  CONTRACT_REFUND: '合約退款',
  SINGLE_ENTRY: '單次入場',
  VENUE_RENTAL: '場地租借',
  OTHER_INCOME: '其他收入',
  MARKETING: '行銷廣告',
  SUPPLIES: '耗材採購',
  UTILITIES: '水電瓦斯',
  MAINTENANCE: '維修保養',
  OTHER_EXPENSE: '其他支出',
  PENDING: '待確認',
  CONFIRMED: '已確認',
  VOIDED: '已作廢',
};

const GENDER_MAP: Record<string, string> = {
  MALE: '男',
  FEMALE: '女',
  OTHER: '其他',
};

/**
 * Translate status to Chinese
 */
export function translateStatus(status: string | null): string {
  return STATUS_MAP[status || ''] || status || '';
}

/**
 * Translate payment method to Chinese
 */
export function translatePaymentMethod(method: string | null): string {
  return PAYMENT_METHOD_MAP[method || ''] || method || '';
}

/**
 * Translate payment type to Chinese
 */
export function translatePaymentType(type: string | null): string {
  return PAYMENT_TYPE_MAP[type || ''] || type || '';
}

/**
 * Translate a ledger direction, category or status to Chinese
 */
export function translateLedger(value: string): string {
  return LEDGER_MAP[value] || value;
}

/**
 * Translate gender to Chinese
 */
export function translateGender(gender: string | null): string {
  return GENDER_MAP[gender || ''] || gender || '';
}

// -----------------------------------------------------------------------------
// Export
// -----------------------------------------------------------------------------

export const exportService = {
  generateExcel,
  generateCsv,
  payrollColumns,
  revenueColumns,
  memberGrowthColumns,
  contractExpiryColumns,
  memberActivityColumns,
  branchPerformanceColumns,
  coachPerformanceColumns,
  lessonRevenueColumns,
  membersColumns,
  contractsColumns,
  paymentsColumns,
  translateStatus,
  translatePaymentMethod,
  translatePaymentType,
  translateGender,
};

export default exportService;
