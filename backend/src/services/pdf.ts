import { createHash } from 'node:crypto';
import { renderTerms } from './contract-terms.js';
import { maskIdNumber } from './member-id-number.js';
import { decryptField } from './personal-data.js';
import { canSign } from './contract-review.js';
import { localToday } from '../utils/report-dates.js';
import puppeteer, { type Browser } from 'puppeteer-core';
import { db, contracts, contractTemplates, employees, members, membershipPlans, branches, payments } from '../db/index.js';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { errorForLog } from '../utils/error-log.js';
import { escapeHtml } from '../utils/html.js';
import { fileService } from './files.js';
export { escapeHtml };

// =============================================================================
// PDF GENERATION SERVICE
// =============================================================================
// Generates PDFs for contracts, invoices, and receipts using Puppeteer

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

export interface PdfGenerationResult {
  success: boolean;
  buffer?: Buffer;
  error?: string;
  notFound?: boolean;
  conflict?: boolean;
}

export type ContractSignatures = {
  member: string;
  representative: string;
  guardian?: { name: string; phone: string; image: string };
};

export interface ContractData {
  contractNo: string;
  memberName: string;
  memberCode: string;
  memberPhone: string;
  memberEmail?: string;
  planName: string;
  planType: string;
  startDate: string;
  endDate: string;
  totalAmount: number;
  branchName: string;
  branchAddress?: string;
  createdAt: string;
  reviewDeliveredOn?: string | null;
  /** The member's signature PNG as a data: URI */
  signatureDataUri?: string;
  representativeDataUri?: string;
  guardian?: ContractSignatures['guardian'];
  signedAt?: string;
}

interface InvoiceData {
  invoiceNo: string;
  memberName: string;
  memberCode: string;
  amount: number;
  paymentMethod: string;
  paymentDate: string;
  description: string;
  branchName: string;
  branchAddress?: string;
  branchTaxId?: string;
}

// -----------------------------------------------------------------------------
// Module State
// -----------------------------------------------------------------------------

let browser: Browser | null = null;

// -----------------------------------------------------------------------------
// Initialization
// -----------------------------------------------------------------------------

/**
 * Get or create browser instance
 */
async function getBrowser(): Promise<Browser> {
  if (!browser || !browser.connected) {
    browser = await puppeteer.launch({
      channel: 'chrome',
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH,
      headless: true,
      args: process.env.PDF_DISABLE_SANDBOX === 'true' ? ['--no-sandbox'] : [],
    });
  }
  return browser;
}

/**
 * Cleanup browser instance
 */
export async function closeBrowser(): Promise<void> {
  // Forget it first, so a render that starts while this one closes launches a fresh browser
  const closing = browser;
  browser = null;
  await closing?.close();
}

const PDF_PAYMENT_SELECT = {
  status: payments.status,
  id: payments.id,
  amount: payments.amount,
  paymentMethod: payments.paymentMethod,
  paymentDate: payments.paymentDate,
  receiptNo: payments.receiptNo,
  notes: payments.notes,
  memberId: payments.memberId,
  branchId: payments.branchId,
};

const PDF_INVOICE_MEMBER_SELECT = {
  fullName: members.fullName,
  memberCode: members.memberCode,
};

const PDF_INVOICE_BRANCH_SELECT = {
  name: branches.name,
  address: branches.address,
  taxId: branches.taxId,
};

// -----------------------------------------------------------------------------
// Contract PDF
// -----------------------------------------------------------------------------

export type SummaryRow = { label: string; value: string };
export type ContractTerms = { templateId: string; name: string; version: number; summary: SummaryRow[]; text: string; digest: string };
export type ContractDocument = {
  memberVersion: string; branchVersion: string; planVersion: string; salesVersion: string | null;
  data: ContractData; birthday: string | null; signingDate: string | null; terms: ContractTerms | null;
};

const money = (value: number) => 'NT$ ' + value.toLocaleString('en-US');

export function contractSummary(data: ContractData): SummaryRow[] {
  const delivered = data.reviewDeliveredOn && new Date(data.reviewDeliveredOn);
  const review = delivered
    ? `本契約於中華民國 ${delivered.getUTCFullYear() - 1911} 年 ${delivered.getUTCMonth() + 1} 月 ${delivered.getUTCDate()} 日交由消費者審閱`
    : '尚未交付';
  return [
    { label: '合約編號', value: data.contractNo },
    { label: '會員姓名', value: data.memberName },
    { label: '會員編號', value: data.memberCode },
    { label: '聯絡電話', value: data.memberPhone },
    { label: '電子郵件', value: data.memberEmail },
    { label: '方案名稱', value: data.planName },
    { label: '方案類型', value: data.planType === 'TIME_BASED' ? '期限制' : '計次制' },
    { label: data.planType === 'COUNT_BASED' ? '可退費期間' : '合約期間', value: `${data.startDate} 至 ${data.endDate}` },
    { label: '簽約分店', value: data.branchName },
    { label: '分店地址', value: data.branchAddress },
    { label: '合約金額', value: money(data.totalAmount) },
    { label: '契約審閱', value: review },
  ].map(({ label, value }) => ({ label, value: value || '—' }));
}

function termText(body: string, data: ContractData, extra: {
  address: string | null; maskedId: string | null; soldCounts: number | null; signDate: string | null; salesPerson: string | null;
}) {
  return renderTerms(body, {
    會員姓名: data.memberName, 電話: data.memberPhone, 地址: extra.address, 身分證末四碼: extra.maskedId,
    分店名稱: data.branchName, 分店地址: data.branchAddress ?? null, 方案名稱: data.planName,
    售出堂數: extra.soldCounts?.toString() ?? null, 單堂價: extra.soldCounts ? money(Math.round(data.totalAmount / extra.soldCounts)) : null,
    總金額: money(data.totalAmount), 起始日: data.startDate, 到期日: data.endDate, 簽約日: extra.signDate, 銷售人員: extra.salesPerson,
  });
}

export function previewContract(planType: string, body: string) {
  const count = planType === 'COUNT_BASED';
  const data: ContractData = {
    contractNo: 'PREVIEW', memberName: '陳小晴', memberCode: 'DEMO001', memberPhone: '0900000000',
    planName: count ? '示範教練課' : '示範會籍', planType, startDate: '2030-01-01', endDate: count ? '2030-03-12' : '2031-01-01',
    totalAmount: 12000, branchName: '示範分店', branchAddress: '示範路一號', createdAt: '2029-12-28', reviewDeliveredOn: '2029-12-28',
  };
  const text = termText(body, data, { address: '範例路二號', maskedId: '****0000', soldCounts: count ? 10 : null,
    signDate: data.startDate, salesPerson: '林小明' });
  return { data, text };
}

export async function loadContractDocument(contractId: string, tenantId: string, branchIds: string[], signingDate: string | null = localToday()): Promise<ContractDocument | null> {
  // One statement keeps the rendered terms, birthday and PDF header on the same database snapshot.
  const [row] = await db.select({
    contractNo: contracts.contractNo, startDate: contracts.startDate, endDate: contracts.endDate, createdAt: contracts.createdAt,
    status: contracts.status, contractPdf: contracts.contractPdf, signDate: contracts.signDate, reviewDeliveredOn: contracts.reviewDeliveredOn, totalAmount: contracts.totalAmount, soldCounts: contracts.soldCounts,
    memberId: members.id, memberName: members.fullName, memberCode: members.memberCode, memberPhone: members.phone,
    memberEmail: members.email, birthday: members.birthday, address: members.address, idNumber: members.idNumber,
    branchName: branches.name, branchAddress: branches.address, planName: membershipPlans.name, planType: membershipPlans.planType,
    salesPerson: employees.fullName, template: { id: contractTemplates.id, body: contractTemplates.body,
      name: contractTemplates.name, version: contractTemplates.version },
    memberVersion: sql<string>`members.xmin::text`, branchVersion: sql<string>`branches.xmin::text`,
    planVersion: sql<string>`membership_plans.xmin::text`, salesVersion: sql<string | null>`employees.xmin::text`,
  }).from(contracts)
    .innerJoin(members, and(eq(members.id, contracts.memberId), eq(members.tenantId, tenantId), inArray(members.branchId, branchIds)))
    .innerJoin(membershipPlans, and(eq(membershipPlans.id, contracts.planId), eq(membershipPlans.tenantId, tenantId)))
    .innerJoin(branches, and(eq(branches.id, contracts.branchId), eq(branches.tenantId, tenantId)))
    .leftJoin(employees, and(eq(employees.id, contracts.salesPersonId), eq(employees.tenantId, tenantId)))
    .leftJoin(contractTemplates, and(eq(contractTemplates.tenantId, tenantId), or(
      eq(contractTemplates.id, contracts.templateId),
      and(isNull(contracts.templateId), eq(contractTemplates.planType, membershipPlans.planType), eq(contractTemplates.isActive, true)),
    )))
    .where(and(eq(contracts.id, contractId), eq(contracts.tenantId, tenantId), inArray(contracts.branchId, branchIds)));
  if (!row) return null;
  const data: ContractData = {
    contractNo: row.contractNo, memberName: row.memberName, memberCode: row.memberCode, memberPhone: row.memberPhone,
    memberEmail: row.memberEmail ?? undefined, planName: row.planName, planType: row.planType, startDate: row.startDate,
    endDate: row.endDate, totalAmount: Number(row.totalAmount), branchName: row.branchName, branchAddress: row.branchAddress ?? undefined,
    createdAt: row.createdAt?.toISOString() ?? row.startDate, reviewDeliveredOn: row.reviewDeliveredOn,
  };
  const { template, birthday, memberVersion, branchVersion, planVersion, salesVersion } = row;
  const snapshot = { memberVersion, branchVersion, planVersion, salesVersion, data, birthday, signingDate };
  if (!template) return { ...snapshot, terms: null };
  let maskedId = null;
  if (row.idNumber) {
    try {
      maskedId = maskIdNumber(decryptField('members.id_number:' + row.memberId, row.idNumber));
    } catch {
      maskedId = '****';
    }
  }
  const signDate = signingDate === null || canSign(row) ? signingDate : row.signDate;
  const text = termText(template.body, data, { address: row.address, salesPerson: row.salesPerson, soldCounts: row.soldCounts, signDate, maskedId });
  const summary = contractSummary(data);
  // Consent follows the document. Row versions are checked separately at write time.
  const digest = createHash('sha256').update(JSON.stringify([summary, text, template.id, signDate])).digest('hex');
  return { ...snapshot, terms: { templateId: template.id, name: template.name, version: template.version, summary, text, digest } };
}

export async function renderContractPdf(document: ContractDocument, signing?: ContractSignatures) {
  const data = signing ? { ...document.data, signatureDataUri: signing.member, representativeDataUri: signing.representative,
    guardian: signing.guardian, signedAt: document.signingDate ?? undefined } : document.data;
  return generatePdfFromHtml(generateContractHtml(data, document.terms));
}

export async function generateContractPdf(contractId: string, tenantId: string, branchIds: string[]): Promise<PdfGenerationResult> {
  try {
    const [contract] = await db.select({ contractPdf: contracts.contractPdf }).from(contracts)
      .where(and(eq(contracts.id, contractId), eq(contracts.tenantId, tenantId), inArray(contracts.branchId, branchIds)));
    if (contract?.contractPdf) {
      const file = await fileService.getContent(contract.contractPdf, tenantId);
      return file?.mimeType === 'application/pdf' ? { success: true, buffer: file.data }
        : { success: false, error: '暫時無法讀取已簽署的合約 PDF' };
    }
    // An unsigned contract has no signing date yet, even on the day it is downloaded.
    const document = await loadContractDocument(contractId, tenantId, branchIds, null);
    if (!document) return { success: false, error: 'Contract not found', notFound: true };
    return { success: true, buffer: await renderContractPdf(document) };
  } catch (error) {
    console.error('[PDFService] Contract PDF generation failed', errorForLog(error));
    return { success: false, error: 'PDF 產生失敗' };
  }
}

export function generateContractHtml(data: ContractData, terms?: { text: string; summary?: SummaryRow[] } | null): string {
  const summary = terms?.summary ?? contractSummary(data);
  const infoRow = ({ label, value }: SummaryRow) => `
    <div class="info-row">
      <span class="info-label">${escapeHtml(label)}：</span>
      <span class="info-value">${escapeHtml(value)}</span>
    </div>`;
  const line = ({ label, value }: SummaryRow) => `${escapeHtml(label)}：${escapeHtml(value)}`;
  return `
    <!DOCTYPE html>
    <html lang="zh-TW">
    <head>
      <meta charset="UTF-8">
      <style>
        body {
          font-family: 'Microsoft JhengHei', 'PingFang TC', sans-serif;
          padding: 40px;
          max-width: 800px;
          margin: 0 auto;
          color: #333;
        }
        .header {
          text-align: center;
          margin-bottom: 40px;
          border-bottom: 2px solid #10b981;
          padding-bottom: 20px;
        }
        .header h1 {
          color: #10b981;
          margin: 0 0 10px 0;
          font-size: 28px;
        }
        .header .subtitle {
          color: #666;
          font-size: 14px;
        }
        .contract-no {
          text-align: right;
          font-size: 14px;
          color: #666;
          margin-bottom: 30px;
        }
        .section {
          margin-bottom: 30px;
        }
        .section-title {
          font-size: 18px;
          font-weight: bold;
          color: #10b981;
          margin-bottom: 15px;
          border-bottom: 1px solid #eee;
          padding-bottom: 5px;
        }
        .info-row {
          display: flex;
          margin-bottom: 10px;
          font-size: 14px;
        }
        .info-label {
          width: 120px;
          color: #666;
          flex-shrink: 0;
        }
        .info-value {
          overflow-wrap: anywhere;
          flex: 1;
        }
        .total-amount {
          font-size: 24px;
          font-weight: bold;
          color: #10b981;
          text-align: right;
          margin: 20px 0 16px;
          padding-top: 10px;
          border-top: 2px solid #eee;
        }
        .terms {
          font-size: 12px;
          color: #666;
          line-height: 1.6;
          margin-top: 40px;
          padding: 20px;
          background: #f9f9f9;
          border-radius: 8px;
        }
        .signing-reference {
          break-after: avoid;
          font-size: 14px;
          margin-bottom: 20px;
        }
        .signing {
          break-inside: avoid;
          margin-top: 40px;
        }
        .signature {
          gap: 20px;
          display: flex;
          justify-content: space-between;
        }
        .signature-box {
          flex: 1;
          min-width: 0;
          overflow-wrap: anywhere;
          text-align: center;
        }
        .signature-image {
          display: block;
          max-width: 100%;
          height: 60px;
          margin: 0 auto -60px;
          object-fit: contain;
        }
        .signature-line {
          border-top: 1px solid #333;
          margin-top: 60px;
          padding-top: 10px;
          font-size: 14px;
        }
        .footer {
          margin-top: 40px;
          text-align: center;
          font-size: 12px;
          color: #999;
        }
      </style>
    </head>
    <body>
      <div class="header">
        <h1>會員合約書</h1>
        <div class="subtitle">Gym Nexus 健身房管理系統</div>
      </div>

      <div class="contract-no">${line(summary[0]!)}</div>
      <div class="section">
        <div class="section-title">會員資料</div>
        ${summary.slice(1, 5).map(infoRow).join('')}
      </div>
      <div class="section">
        <div class="section-title">合約內容</div>
        ${summary.slice(5, -2).map(infoRow).join('')}
      </div>
      <div class="total-amount">${line(summary.at(-2)!)}</div>
      ${infoRow(summary.at(-1)!)}

      <div class="terms">
        <strong>合約條款</strong>
        <div style="white-space: pre-wrap; overflow-wrap: anywhere">${escapeHtml(terms?.text ?? '尚未設定合約條款，本文件不可用於簽約')}</div>
      </div>

      <div class="signing">
        <div class="signing-reference">本頁為合約 ${escapeHtml(data.contractNo)} 的簽署頁</div>
        <div class="signature">
          <div class="signature-box">
            ${data.signatureDataUri ? `<img class="signature-image" src="${escapeHtml(data.signatureDataUri)}" alt="會員簽名">` : ''}
            <div class="signature-line">會員簽名</div>
          </div>
          ${data.guardian ? `
          <div class="signature-box">
            <img class="signature-image" src="${escapeHtml(data.guardian.image)}" alt="法定代理人簽名">
            <div class="signature-line">法定代理人</div>
            <div>${escapeHtml(data.guardian.name)}</div>
            <div>${escapeHtml(data.guardian.phone)}</div>
          </div>` : ''}
          <div class="signature-box">
            ${data.representativeDataUri ? `<img class="signature-image" src="${escapeHtml(data.representativeDataUri)}" alt="健身房代表簽名">` : ''}
            <div class="signature-line">健身房代表</div>
          </div>
        </div>
      </div>

      <div class="footer">
        合約建立日期：${new Date(data.createdAt).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' })}
        ${data.signedAt ? ` 簽署完成日期：${new Date(data.signedAt).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' })}` : ''}
      </div>
    </body>
    </html>
  `;
}

// -----------------------------------------------------------------------------
// Invoice PDF
// -----------------------------------------------------------------------------

/**
 * Generate invoice PDF for a payment
 */
export async function generateInvoicePdf(paymentId: string, tenantId: string, branchIds: string[]): Promise<PdfGenerationResult> {
  try {
    // Fetch payment data
    const [payment] = await db
      .select(PDF_PAYMENT_SELECT)
      .from(payments)
      .where(and(eq(payments.id, paymentId), eq(payments.tenantId, tenantId), inArray(payments.branchId, branchIds)))
      .limit(1);

    if (!payment) {
      return { success: false, error: 'Payment not found', notFound: true };
    }
    if (payment.status === 'VOIDED') return { success: false, conflict: true, error: '此筆付款已作廢' };

    // Fetch related data in parallel
    const [[member], [branch]] = await Promise.all([
      db
        .select(PDF_INVOICE_MEMBER_SELECT)
        .from(members)
        .where(and(eq(members.id, payment.memberId), eq(members.tenantId, tenantId), inArray(members.branchId, branchIds)))
        .limit(1),
      db
        .select(PDF_INVOICE_BRANCH_SELECT)
        .from(branches)
        .where(and(eq(branches.id, payment.branchId), eq(branches.tenantId, tenantId)))
        .limit(1),
    ]);

    if (!member) return { success: false, notFound: true, error: 'Payment not found' };
    const invoiceData: InvoiceData = {
      invoiceNo: payment.receiptNo || `INV-${payment.id.substring(0, 8).toUpperCase()}`,
      memberName: member?.fullName || 'Unknown',
      memberCode: member?.memberCode || '',
      amount: parseFloat(payment.amount),
      paymentMethod: formatPaymentMethod(payment.paymentMethod),
      paymentDate: localToday(payment.paymentDate),
      description: payment.notes || '健身房費用',
      branchName: branch?.name || 'Unknown Branch',
      branchAddress: branch?.address || undefined,
      branchTaxId: branch?.taxId || undefined,
    };

    // Generate HTML
    const html = generateInvoiceHtml(invoiceData);

    // Generate PDF
    const buffer = await generatePdfFromHtml(html);

    return { success: true, buffer };

  } catch (error) {
    console.error('[PDFService] Invoice PDF error:', error);
    return { success: false, error: 'PDF 產生失敗' };
  }
}

function generateInvoiceHtml(data: InvoiceData): string {
  return `
    <!DOCTYPE html>
    <html lang="zh-TW">
    <head>
      <meta charset="UTF-8">
      <style>
        body {
          font-family: 'Microsoft JhengHei', 'PingFang TC', sans-serif;
          padding: 40px;
          max-width: 800px;
          margin: 0 auto;
          color: #333;
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          margin-bottom: 40px;
          border-bottom: 3px solid #6366f1;
          padding-bottom: 20px;
        }
        .company-info h1 {
          color: #6366f1;
          margin: 0 0 10px 0;
          font-size: 24px;
        }
        .company-info p {
          margin: 5px 0;
          font-size: 12px;
          color: #666;
        }
        .invoice-info {
          text-align: right;
        }
        .invoice-info h2 {
          color: #6366f1;
          margin: 0 0 10px 0;
          font-size: 28px;
        }
        .invoice-info p {
          margin: 5px 0;
          font-size: 14px;
        }
        .client-info {
          margin-bottom: 30px;
          padding: 20px;
          background: #f5f5f5;
          border-radius: 8px;
        }
        .client-info h3 {
          margin: 0 0 15px 0;
          font-size: 16px;
          color: #6366f1;
        }
        .client-info p {
          margin: 5px 0;
          font-size: 14px;
        }
        .items-table {
          width: 100%;
          border-collapse: collapse;
          margin-bottom: 30px;
        }
        .items-table th {
          background: #6366f1;
          color: white;
          padding: 12px;
          text-align: left;
          font-size: 14px;
        }
        .items-table td {
          padding: 12px;
          border-bottom: 1px solid #eee;
          font-size: 14px;
        }
        .items-table .amount {
          text-align: right;
        }
        .total-section {
          text-align: right;
          margin-top: 20px;
        }
        .total-row {
          display: flex;
          justify-content: flex-end;
          margin-bottom: 10px;
          font-size: 14px;
        }
        .total-label {
          width: 120px;
          text-align: right;
          margin-right: 20px;
        }
        .total-value {
          width: 150px;
          text-align: right;
        }
        .grand-total {
          font-size: 24px;
          font-weight: bold;
          color: #6366f1;
          border-top: 2px solid #6366f1;
          padding-top: 15px;
          margin-top: 15px;
        }
        .payment-info {
          margin-top: 30px;
          padding: 20px;
          background: #f0fdf4;
          border-radius: 8px;
          border-left: 4px solid #10b981;
        }
        .payment-info h3 {
          margin: 0 0 10px 0;
          font-size: 16px;
          color: #10b981;
        }
        .payment-info p {
          margin: 5px 0;
          font-size: 14px;
        }
        .footer {
          margin-top: 40px;
          text-align: center;
          font-size: 12px;
          color: #999;
          border-top: 1px solid #eee;
          padding-top: 20px;
        }
      </style>
    </head>
    <body>
      <div class="header">
        <div class="company-info">
          <h1>Gym Nexus</h1>
          <p>${escapeHtml(data.branchName)}</p>
          ${data.branchAddress ? `<p>${escapeHtml(data.branchAddress)}</p>` : ''}
          ${data.branchTaxId ? `<p>統一編號：${escapeHtml(data.branchTaxId)}</p>` : ''}
        </div>
        <div class="invoice-info">
          <h2>收據</h2>
          <p><strong>單號：</strong>${escapeHtml(data.invoiceNo)}</p>
          <p><strong>日期：</strong>${escapeHtml(data.paymentDate)}</p>
        </div>
      </div>

      <div class="client-info">
        <h3>會員資料</h3>
        <p><strong>姓名：</strong>${escapeHtml(data.memberName)}</p>
        <p><strong>會員編號：</strong>${escapeHtml(data.memberCode)}</p>
      </div>

      <table class="items-table">
        <thead>
          <tr>
            <th>項目說明</th>
            <th class="amount">金額</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>${escapeHtml(data.description)}</td>
            <td class="amount">NT$ ${data.amount.toLocaleString()}</td>
          </tr>
        </tbody>
      </table>

      <div class="total-section">
        <div class="total-row grand-total">
          <span class="total-label">總計：</span>
          <span class="total-value">NT$ ${data.amount.toLocaleString()}</span>
        </div>
      </div>

      <div class="payment-info">
        <h3>付款資訊</h3>
        <p><strong>付款方式：</strong>${escapeHtml(data.paymentMethod)}</p>
        <p><strong>付款日期：</strong>${escapeHtml(data.paymentDate)}</p>
        <p><strong>付款狀態：</strong>已付款</p>
      </div>

      <div class="footer">
        感謝您的支持！<br>
        此收據由系統自動生成
      </div>
    </body>
    </html>
  `;
}

// -----------------------------------------------------------------------------
// Helper Functions
// -----------------------------------------------------------------------------

export function isAllowedPdfRequest(url: string): boolean {
  return url === 'about:blank' || url.startsWith('data:image/png;base64,');
}

// shortcut: in-process limit on concurrent Chromium pages, so a burst of downloads queues
// instead of exhausting memory. Move PDF rendering to a worker queue if volume outgrows
// one process (#14). One page at a time: the API container has 512 MB, and Chromium adds
// about 120 MB idle, 210 MB rendering one page and up to 310 MB rendering two.
const MAX_CONCURRENT_PDF_PAGES = Math.max(1, Number(process.env.PDF_MAX_CONCURRENCY) || 1);
let activePdfPages = 0;
const waitingForPdfPage: Array<() => void> = [];

/** Run fn with at most `limit` concurrent callers; the rest wait in FIFO order. */
export async function withPdfSlot<T>(fn: () => Promise<T>, limit = MAX_CONCURRENT_PDF_PAGES): Promise<T> {
  if (activePdfPages < limit) {
    activePdfPages++;
  } else {
    // The releasing caller hands its slot over, so activePdfPages stays the same
    await new Promise<void>((resolve) => waitingForPdfPage.push(resolve));
  }
  try {
    return await fn();
  } finally {
    const next = waitingForPdfPage.shift();
    if (next) next();
    else activePdfPages--;
  }
}

// Chromium holds ~120 MB while idle; relaunching it costs ~150 ms, so close it between bursts.
const BROWSER_IDLE_MS = 30_000;
let pendingPdfJobs = 0;
let idleClose: ReturnType<typeof setTimeout> | undefined;

export async function generatePdfFromHtml(html: string): Promise<Buffer> {
  pendingPdfJobs++;
  clearTimeout(idleClose);
  try {
    return await withPdfSlot(() => renderPdf(html));
  } finally {
    if (--pendingPdfJobs === 0) {
      idleClose = setTimeout(() => {
        closeBrowser().catch((error) => console.error('[PDFService] Closing idle browser failed:', error));
      }, BROWSER_IDLE_MS);
      idleClose.unref();
    }
  }
}

export class InvalidPdfImageError extends Error {}

async function renderPdf(html: string): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage();

  try {
    // Templates are self-contained: no JS, and only inline PNG images and about:blank
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (isAllowedPdfRequest(request.url())) {
        void request.continue();
      } else {
        void request.abort();
      }
    });

    await page.setContent(html, { waitUntil: 'load' });
    const invalidImage = await page.$$eval('img', async images => {
      const results = await Promise.allSettled(images.map(image => image.decode()));
      if (results.some(result => result.status === 'rejected')) return true;
      // A transparent or all-white PNG leaves no signature on the printed page.
      return images.some(image => {
        if (!image.classList.contains('signature-image')) return false;
        const canvas = image.ownerDocument.createElement('canvas');
        canvas.width = Math.min(image.naturalWidth, 1024);
        canvas.height = Math.min(image.naturalHeight, 1024);
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data.every((value: number) => value === 255);
      });
    });
    if (invalidImage) throw new InvalidPdfImageError();

    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: {
        top: '20mm',
        right: '15mm',
        bottom: '20mm',
        left: '15mm',
      },
    });

    return Buffer.from(pdfBuffer);
  } finally {
    await page.close();
  }
}

const PAYMENT_METHOD_NAMES: Record<string, string> = {
  CASH: '現金',
  CREDIT_CARD: '信用卡',
  DEBIT_CARD: '金融卡',
  BANK_TRANSFER: '銀行轉帳',
  LINE_PAY: 'LINE Pay',
  OTHER: '其他',
};

function formatPaymentMethod(method: string | null): string {
  return PAYMENT_METHOD_NAMES[method || ''] || method || '未指定';
}

// -----------------------------------------------------------------------------
// Export
// -----------------------------------------------------------------------------

export const pdfService = {
  generateContractPdf,
  generateInvoicePdf,
  closeBrowser,
};

export default pdfService;
