import { describe, it, expect, beforeAll } from 'vitest';
import {
  generateCsv,
  generateExcel,
  translateStatus,
  translatePaymentMethod,
  translatePaymentType,
  translateGender,
  payrollColumns,
  membersColumns,
  contractsColumns,
  paymentsColumns,
  revenueColumns,
  branchPerformanceColumns,
  coachPerformanceColumns,
  memberGrowthColumns,
  contractExpiryColumns,
  memberActivityColumns,
  type ExportColumn,
} from '../src/services/export.js';

async function loadWorkbook(buffer: Buffer) {
  const ExcelJS = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  return workbook;
}

// =============================================================================
// EXPORT SERVICE UNIT TESTS
// =============================================================================

describe('Export Service', () => {
  // ---------------------------------------------------------------------------
  // CSV Generation Tests
  // ---------------------------------------------------------------------------
  describe('generateCsv', () => {
    it('should generate valid CSV with headers and data', () => {
      const columns: ExportColumn[] = [
        { header: '姓名', key: 'name' },
        { header: '年齡', key: 'age' },
      ];
      const data = [
        { name: '張三', age: 25 },
        { name: '李四', age: 30 },
      ];

      const result = generateCsv(columns, data);

      expect(result.success).toBe(true);
      expect(result.buffer).toBeDefined();

      const content = result.buffer!.toString('utf-8');
      // Check BOM is present
      expect(content.startsWith('\ufeff')).toBe(true);
      // Check headers
      expect(content).toContain('姓名,年齡');
      // Check data
      expect(content).toContain('張三,25');
      expect(content).toContain('李四,30');
    });

    it('should handle empty data', () => {
      const columns: ExportColumn[] = [
        { header: '姓名', key: 'name' },
      ];
      const data: Record<string, unknown>[] = [];

      const result = generateCsv(columns, data);

      expect(result.success).toBe(true);
      expect(result.buffer).toBeDefined();

      const content = result.buffer!.toString('utf-8');
      // Should only have header
      expect(content).toContain('姓名');
    });

    it('should escape fields containing commas', () => {
      const columns: ExportColumn[] = [
        { header: '地址', key: 'address' },
      ];
      const data = [
        { address: '台北市,信義區' },
      ];

      const result = generateCsv(columns, data);
      const content = result.buffer!.toString('utf-8');

      // Field with comma should be quoted
      expect(content).toContain('"台北市,信義區"');
    });

    it('should escape fields containing quotes', () => {
      const columns: ExportColumn[] = [
        { header: '備註', key: 'notes' },
      ];
      const data = [
        { notes: '他說"你好"' },
      ];

      const result = generateCsv(columns, data);
      const content = result.buffer!.toString('utf-8');

      // Quotes should be doubled and field quoted
      expect(content).toContain('"他說""你好"""');
    });

    it('should escape fields containing newlines', () => {
      const columns: ExportColumn[] = [
        { header: '備註', key: 'notes' },
      ];
      const data = [
        { notes: '第一行\n第二行' },
      ];

      const result = generateCsv(columns, data);
      const content = result.buffer!.toString('utf-8');

      // Field with newline should be quoted
      expect(content).toContain('"第一行\n第二行"');
    });

    it('should handle null and undefined values', () => {
      const columns: ExportColumn[] = [
        { header: '姓名', key: 'name' },
        { header: 'Email', key: 'email' },
      ];
      const data = [
        { name: '張三', email: null },
        { name: '李四', email: undefined },
      ];

      const result = generateCsv(columns, data);

      expect(result.success).toBe(true);
      const content = result.buffer!.toString('utf-8');
      // Null/undefined should become empty string
      expect(content).toContain('張三,');
    });

    it('should handle Date objects', () => {
      const columns: ExportColumn[] = [
        { header: '日期', key: 'date' },
      ];
      const date = new Date('2024-03-15T10:30:00Z');
      const data = [
        { date },
      ];

      const result = generateCsv(columns, data);
      const content = result.buffer!.toString('utf-8');

      // Date should be formatted as YYYY-MM-DD
      expect(content).toContain('2024-03-15');
    });

    it('should handle numeric values', () => {
      const columns: ExportColumn[] = [
        { header: '金額', key: 'amount' },
      ];
      const data = [
        { amount: 12345.67 },
      ];

      const result = generateCsv(columns, data);
      const content = result.buffer!.toString('utf-8');

      expect(content).toContain('12345.67');
    });
  });

  // ---------------------------------------------------------------------------
  // Excel Generation Tests
  // ---------------------------------------------------------------------------
  describe('generateExcel', () => {
    // Cold exceljs import is ~1s idle but can exceed testTimeout on a loaded machine; pay it in a hook.
    beforeAll(async () => {
      await import('exceljs');
    }, 180_000);

    it('should generate valid Excel buffer', async () => {
      const columns: ExportColumn[] = [
        { header: '姓名', key: 'name', width: 15 },
        { header: '年齡', key: 'age', width: 10 },
      ];
      const data = [
        { name: '張三', age: 25 },
        { name: '李四', age: 30 },
      ];

      const result = await generateExcel(columns, data, '測試工作表');

      expect(result.success).toBe(true);
      expect(result.buffer).toBeDefined();
      expect(result.buffer!.length).toBeGreaterThan(0);

      // Excel files start with PK (ZIP signature)
      expect(result.buffer![0]).toBe(0x50); // 'P'
      expect(result.buffer![1]).toBe(0x4b); // 'K'
    });

    it('should handle empty data', async () => {
      const columns: ExportColumn[] = [
        { header: '姓名', key: 'name' },
      ];
      const data: Record<string, unknown>[] = [];

      const result = await generateExcel(columns, data);

      expect(result.success).toBe(true);
      expect(result.buffer).toBeDefined();
    });

    it('should use default sheet name', async () => {
      const columns: ExportColumn[] = [
        { header: '姓名', key: 'name' },
      ];
      const data = [{ name: '測試' }];

      const result = await generateExcel(columns, data);

      expect(result.success).toBe(true);
      const workbook = await loadWorkbook(result.buffer!);
      expect(workbook.worksheets.map((ws) => ws.name)).toEqual(['Sheet1']);
      expect(workbook.worksheets[0].getCell('A1').value).toBe('姓名');
      expect(workbook.worksheets[0].getCell('A2').value).toBe('測試');
    });

    it('should handle special characters in data', async () => {
      const columns: ExportColumn[] = [
        { header: '特殊字元', key: 'special' },
      ];
      const data = [
        { special: '!@#$%^&*()' },
        { special: '中文字元' },
        { special: '日本語テスト' },
      ];

      const result = await generateExcel(columns, data, '特殊字元測試');

      expect(result.success).toBe(true);
      const sheet = (await loadWorkbook(result.buffer!)).getWorksheet('特殊字元測試')!;
      expect([2, 3, 4].map((r) => sheet.getCell(`A${r}`).value)).toEqual(['!@#$%^&*()', '中文字元', '日本語テスト']);
    });
  });

  // ---------------------------------------------------------------------------
  // Translation Helper Tests
  // ---------------------------------------------------------------------------
  describe('translateStatus', () => {
    it('should translate member statuses', () => {
      expect(translateStatus('ACTIVE')).toBe('有效');
      expect(translateStatus('EXPIRED')).toBe('已過期');
      expect(translateStatus('SUSPENDED')).toBe('已停權');
      expect(translateStatus('BANNED')).toBe('已封鎖');
    });

    it('should translate contract statuses', () => {
      expect(translateStatus('DRAFT')).toBe('草稿');
      expect(translateStatus('PAUSED')).toBe('暫停中');
      expect(translateStatus('CANCELLED')).toBe('已取消');
      expect(translateStatus('TRANSFERRED')).toBe('已轉讓');
    });

    it('should translate payroll statuses', () => {
      expect(translateStatus('PENDING')).toBe('待審核');
      expect(translateStatus('APPROVED')).toBe('已核准');
      expect(translateStatus('PAID')).toBe('已發放');
    });

    it('should translate payment statuses', () => {
      expect(translateStatus('UNPAID')).toBe('未付款');
      expect(translateStatus('PARTIAL')).toBe('部分付款');
    });

    it('should handle null and unknown values', () => {
      expect(translateStatus(null)).toBe('');
      expect(translateStatus('UNKNOWN_STATUS')).toBe('UNKNOWN_STATUS');
    });
  });

  describe('translatePaymentMethod', () => {
    it('should translate all payment methods', () => {
      expect(translatePaymentMethod('CASH')).toBe('現金');
      expect(translatePaymentMethod('CREDIT_CARD')).toBe('信用卡');
      expect(translatePaymentMethod('DEBIT_CARD')).toBe('金融卡');
      expect(translatePaymentMethod('BANK_TRANSFER')).toBe('銀行轉帳');
      expect(translatePaymentMethod('LINE_PAY')).toBe('LINE Pay');
      expect(translatePaymentMethod('OTHER')).toBe('其他');
    });

    it('should handle null and unknown values', () => {
      expect(translatePaymentMethod(null)).toBe('');
      expect(translatePaymentMethod('CRYPTO')).toBe('CRYPTO');
    });
  });

  describe('translatePaymentType', () => {
    it('should translate payment types', () => {
      expect(translatePaymentType('INCOME')).toBe('收入');
      expect(translatePaymentType('REFUND')).toBe('退款');
    });

    it('should handle null and unknown values', () => {
      expect(translatePaymentType(null)).toBe('');
      expect(translatePaymentType('UNKNOWN')).toBe('UNKNOWN');
    });
  });

  describe('translateGender', () => {
    it('should translate genders', () => {
      expect(translateGender('MALE')).toBe('男');
      expect(translateGender('FEMALE')).toBe('女');
      expect(translateGender('OTHER')).toBe('其他');
    });

    it('should handle null and unknown values', () => {
      expect(translateGender(null)).toBe('');
      expect(translateGender('UNKNOWN')).toBe('UNKNOWN');
    });
  });

  // ---------------------------------------------------------------------------
  // Column Definition Tests
  // ---------------------------------------------------------------------------
  describe('Column Definitions', () => {
    it('should have valid payroll columns', () => {
      expect(payrollColumns.length).toBeGreaterThan(0);
      expect(payrollColumns.every(col => col.header && col.key)).toBe(true);
      expect(payrollColumns.some(col => col.key === 'employeeCode')).toBe(true);
      expect(payrollColumns.some(col => col.key === 'netSalary')).toBe(true);
    });

    it('should have valid members columns', () => {
      expect(membersColumns.length).toBeGreaterThan(0);
      expect(membersColumns.every(col => col.header && col.key)).toBe(true);
      expect(membersColumns.some(col => col.key === 'memberCode')).toBe(true);
      expect(membersColumns.some(col => col.key === 'fullName')).toBe(true);
    });

    it('should have valid contracts columns', () => {
      expect(contractsColumns.length).toBeGreaterThan(0);
      expect(contractsColumns.every(col => col.header && col.key)).toBe(true);
      expect(contractsColumns.some(col => col.key === 'contractNo')).toBe(true);
      expect(contractsColumns.some(col => col.key === 'status')).toBe(true);
    });

    it('should have valid payments columns', () => {
      expect(paymentsColumns.length).toBeGreaterThan(0);
      expect(paymentsColumns.every(col => col.header && col.key)).toBe(true);
      expect(paymentsColumns.some(col => col.key === 'receiptNo')).toBe(true);
      expect(paymentsColumns.some(col => col.key === 'amount')).toBe(true);
    });

    it('should have valid revenue columns', () => {
      expect(revenueColumns.length).toBeGreaterThan(0);
      expect(revenueColumns.every(col => col.header && col.key)).toBe(true);
      expect(revenueColumns.some(col => col.key === 'date')).toBe(true);
      expect(revenueColumns.some(col => col.key === 'total')).toBe(true);
    });

    it('should have valid branch performance columns', () => {
      expect(branchPerformanceColumns.length).toBeGreaterThan(0);
      expect(branchPerformanceColumns.every(col => col.header && col.key)).toBe(true);
      expect(branchPerformanceColumns.some(col => col.key === 'branchName')).toBe(true);
      expect(branchPerformanceColumns.some(col => col.key === 'revenue')).toBe(true);
      expect(branchPerformanceColumns.some(col => col.key === 'previousRevenue')).toBe(true);
      expect(branchPerformanceColumns.some(col => col.key === 'revenueGrowth')).toBe(true);
      expect(branchPerformanceColumns.some(col => col.key === 'newMembers')).toBe(true);
      expect(branchPerformanceColumns.some(col => col.key === 'checkIns')).toBe(true);
      expect(branchPerformanceColumns.some(col => col.key === 'activeContracts')).toBe(true);
    });

    it('should have valid coach performance columns', () => {
      expect(coachPerformanceColumns.length).toBeGreaterThan(0);
      expect(coachPerformanceColumns.every(col => col.header && col.key)).toBe(true);
      expect(coachPerformanceColumns.some(col => col.key === 'coachName')).toBe(true);
      expect(coachPerformanceColumns.some(col => col.key === 'coachCode')).toBe(true);
      expect(coachPerformanceColumns.some(col => col.key === 'branchName')).toBe(true);
      expect(coachPerformanceColumns.some(col => col.key === 'classesTaught')).toBe(true);
      expect(coachPerformanceColumns.some(col => col.key === 'totalStudents')).toBe(true);
      expect(coachPerformanceColumns.some(col => col.key === 'satisfactionRating')).toBe(true);
      expect(coachPerformanceColumns.some(col => col.key === 'reviewCount')).toBe(true);
      expect(coachPerformanceColumns.some(col => col.key === 'attendanceRate')).toBe(true);
    });

    it('should have valid member growth columns', () => {
      expect(memberGrowthColumns.length).toBeGreaterThan(0);
      expect(memberGrowthColumns.every(col => col.header && col.key)).toBe(true);
      expect(memberGrowthColumns.some(col => col.key === 'month')).toBe(true);
      expect(memberGrowthColumns.some(col => col.key === 'count')).toBe(true);
    });

    it('should have valid contract expiry columns', () => {
      expect(contractExpiryColumns.length).toBeGreaterThan(0);
      expect(contractExpiryColumns.every(col => col.header && col.key)).toBe(true);
      expect(contractExpiryColumns.some(col => col.key === 'contractNo')).toBe(true);
      expect(contractExpiryColumns.some(col => col.key === 'memberName')).toBe(true);
      expect(contractExpiryColumns.some(col => col.key === 'endDate')).toBe(true);
      expect(contractExpiryColumns.some(col => col.key === 'daysUntilExpiry')).toBe(true);
    });

    it('should have valid member activity columns', () => {
      expect(memberActivityColumns.length).toBeGreaterThan(0);
      expect(memberActivityColumns.every(col => col.header && col.key)).toBe(true);
      expect(memberActivityColumns.some(col => col.key === 'date')).toBe(true);
      expect(memberActivityColumns.some(col => col.key === 'count')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // Integration-like Tests
  // ---------------------------------------------------------------------------
  describe('Real-world Scenarios', () => {
    it('should export payroll data correctly', async () => {
      const data = [
        {
          employeeCode: 'E001',
          employeeName: '王小明',
          jobTitle: '健身教練',
          branchName: '台北總店',
          period: '2024-03',
          baseSalary: 35000,
          overtimeHours: 10,
          overtimePay: 2500,
          commission: 5000,
          bonus: 3000,
          deductions: 1500,
          netSalary: 44000,
          status: '已發放',
        },
      ];

      const csvResult = generateCsv(payrollColumns, data);
      // columns follow the definition; keys the row lacks stay empty
      expect(csvResult.buffer!.toString('utf-8').split('\r\n')[1])
        .toBe('E001,王小明,健身教練,台北總店,2024-03,,,35000,10,2500,5000,3000,1500,44000,已發放');

      const excelResult = await generateExcel(payrollColumns, data, '薪資記錄');
      const sheet = (await loadWorkbook(excelResult.buffer!)).getWorksheet('薪資記錄')!;
      expect([sheet.getCell('A2').value, sheet.getCell('N2').value]).toEqual(['E001', 44000]);
    });

    it('should export member list correctly', async () => {
      const data = [
        {
          memberCode: 'M000001',
          fullName: '陳大文',
          phone: '0912345678',
          email: 'test@example.com',
          gender: '男',
          status: '有效',
          joinDate: '2024-01-15',
          branchName: '台北總店',
        },
      ];

      const csvResult = generateCsv(membersColumns, data);
      expect(csvResult.buffer!.toString('utf-8').split('\r\n')[1])
        .toBe('M000001,陳大文,0912345678,test@example.com,男,有效,2024-01-15,台北總店');

      const excelResult = await generateExcel(membersColumns, data, '會員列表');
      const sheet = (await loadWorkbook(excelResult.buffer!)).getWorksheet('會員列表')!;
      expect(sheet.getCell('C2').value).toBe('0912345678'); // the leading zero survives
    });

    it('should handle large datasets', async () => {
      const columns: ExportColumn[] = [
        { header: 'ID', key: 'id' },
        { header: '名稱', key: 'name' },
        { header: '金額', key: 'amount' },
      ];

      // Generate 1000 rows
      const data = Array.from({ length: 1000 }, (_, i) => ({
        id: i + 1,
        name: `測試項目 ${i + 1}`,
        amount: Math.random() * 10000,
      }));

      const csvResult = generateCsv(columns, data);
      const lines = csvResult.buffer!.toString('utf-8').split('\r\n');
      expect(lines).toHaveLength(1001);
      expect(lines[1000]).toBe(`1000,測試項目 1000,${data[999]!.amount}`);

      const excelResult = await generateExcel(columns, data, '大量資料');
      const sheet = (await loadWorkbook(excelResult.buffer!)).getWorksheet('大量資料')!;
      expect(sheet.rowCount).toBe(1001);
      expect(sheet.getCell('B1001').value).toBe('測試項目 1000');
    });

    it('should export branch performance data correctly', async () => {
      const data = [
        {
          branchName: '台北總店',
          revenue: 1500000,
          previousRevenue: 1200000,
          revenueGrowth: '25.00%',
          newMembers: 45,
          checkIns: 3200,
          activeContracts: 180,
        },
        {
          branchName: '新竹分店',
          revenue: 800000,
          previousRevenue: 750000,
          revenueGrowth: '6.67%',
          newMembers: 28,
          checkIns: 1800,
          activeContracts: 95,
        },
      ];

      const csvResult = generateCsv(branchPerformanceColumns, data);
      expect(csvResult.success).toBe(true);
      const csvContent = csvResult.buffer!.toString('utf-8');
      expect(csvContent).toContain('分店名稱');
      expect(csvContent).toContain('營收');
      expect(csvContent).toContain('台北總店');
      expect(csvContent).toContain('1500000');

      const excelResult = await generateExcel(branchPerformanceColumns, data, '分店業績');
      expect(excelResult.success).toBe(true);
    });

    it('should export coach performance data correctly', async () => {
      const data = [
        {
          coachName: '王教練',
          coachCode: 'C001',
          branchName: '台北總店',
          classesTaught: 48,
          totalStudents: 25,
          satisfactionRating: '4.8',
          reviewCount: 35,
          attendanceRate: '95.00%',
        },
        {
          coachName: '李教練',
          coachCode: 'C002',
          branchName: '新竹分店',
          classesTaught: 36,
          totalStudents: 18,
          satisfactionRating: '4.5',
          reviewCount: 22,
          attendanceRate: '92.50%',
        },
      ];

      const csvResult = generateCsv(coachPerformanceColumns, data);
      expect(csvResult.success).toBe(true);
      const csvContent = csvResult.buffer!.toString('utf-8');
      expect(csvContent).toContain('教練姓名');
      expect(csvContent).toContain('授課堂數');
      expect(csvContent).toContain('王教練');
      expect(csvContent).toContain('48');

      const excelResult = await generateExcel(coachPerformanceColumns, data, '教練績效');
      expect(excelResult.success).toBe(true);
    });

    it('should handle coach performance with null satisfaction rating', async () => {
      const data = [
        {
          coachName: '新教練',
          coachCode: 'C003',
          branchName: '台北總店',
          classesTaught: 5,
          totalStudents: 3,
          satisfactionRating: null,
          reviewCount: 0,
          attendanceRate: '100.00%',
        },
      ];

      const csvResult = generateCsv(coachPerformanceColumns, data);
      expect(csvResult.buffer!.toString('utf-8').split('\r\n')[1])
        .toBe('新教練,C003,台北總店,5,3,,0,100.00%');

      const excelResult = await generateExcel(coachPerformanceColumns, data, '教練績效');
      const sheet = (await loadWorkbook(excelResult.buffer!)).getWorksheet('教練績效')!;
      expect(sheet.getCell('F2').value).toBe('');
    });
  });
});
