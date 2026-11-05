import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';

/**
 * Format currency with Indian grouping
 */
function formatCurrency(amount) {
  const num = Math.abs(parseFloat(amount) || 0);
  return '₹' + num.toLocaleString('en-IN');
}

/**
 * Helper to render an HTML DOM element to a canvas
 */
async function renderElementToCanvas(container) {
  document.body.appendChild(container);
  try {
    return await html2canvas(container, {
      scale: 2.2, // Crisp 200+ DPI
      useCORS: true,
      logging: false,
      backgroundColor: '#FFFFFF'
    });
  } finally {
    if (container.parentNode) {
      document.body.removeChild(container);
    }
  }
}

/**
 * Helper to create standard A4 page container
 */
function createPageContainer() {
  const page = document.createElement('div');
  page.style.position = 'fixed';
  page.style.top = '-9999px';
  page.style.left = '-9999px';
  page.style.width = '794px';
  page.style.minHeight = '1123px';
  page.style.maxHeight = '1123px';
  page.style.backgroundColor = '#FFFFFF';
  page.style.color = '#0F172A';
  page.style.fontFamily = "'Noto Sans Tamil', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  page.style.boxSizing = 'border-box';
  page.style.padding = '24px 28px';
  page.style.display = 'flex';
  page.style.flexDirection = 'column';
  page.style.justifyContent = 'space-between';
  page.style.zIndex = '-1000';
  return page;
}

/**
 * Render repeated table header
 */
function renderTableHeaderHtml() {
  return `
    <tr style="background-color: #0F172A; color: #FFFFFF; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px;">
      <th style="padding: 7px 6px; text-align: left; width: 11%; border-top-left-radius: 6px;">Date</th>
      <th style="padding: 7px 6px; text-align: left; width: 27%;">Description</th>
      <th style="padding: 7px 6px; text-align: center; width: 13%;">Type</th>
      <th style="padding: 7px 6px; text-align: center; width: 9%;">Method</th>
      <th style="padding: 7px 6px; text-align: right; width: 12%;">Income (+)</th>
      <th style="padding: 7px 6px; text-align: right; width: 12%;">Expense (-)</th>
      <th style="padding: 7px 6px; text-align: right; width: 12%;">Withdrawal (-)</th>
      <th style="padding: 7px 6px; text-align: right; width: 14%; border-top-right-radius: 6px;">Balance</th>
    </tr>
  `;
}

/**
 * Render single transaction row
 */
function renderTransactionRowHtml(tx, index) {
  const isEven = index % 2 === 0;
  const rowBg = isEven ? '#FFFFFF' : '#F8FAFC';

  let typeBadge = '';
  if (tx.type === 'INCOME') {
    typeBadge = '<span style="background: #DCFCE7; color: #15803D; padding: 2px 6px; border-radius: 4px; font-weight: 800; font-size: 8.5px;">INCOME</span>';
  } else if (tx.type === 'EXPENSE') {
    typeBadge = '<span style="background: #FEE2E2; color: #B91C1C; padding: 2px 6px; border-radius: 4px; font-weight: 800; font-size: 8.5px;">EXPENSE</span>';
  } else {
    typeBadge = '<span style="background: #EEF2FF; color: #4338CA; padding: 2px 6px; border-radius: 4px; font-weight: 800; font-size: 8.5px;">ATM WITHDRAWAL</span>';
  }

  const incCell = tx.income !== null
    ? `<span style="color: #16A34A; font-weight: 800;">+${formatCurrency(tx.income)}</span>`
    : `<span style="color: #94A3B8;">—</span>`;

  const expCell = tx.expense !== null
    ? `<span style="color: #DC2626; font-weight: 800;">-${formatCurrency(tx.expense)}</span>`
    : `<span style="color: #94A3B8;">—</span>`;

  const wthCell = tx.withdrawal !== null
    ? `<span style="color: #4338CA; font-weight: 800;">-${formatCurrency(tx.withdrawal)}</span>`
    : `<span style="color: #94A3B8;">—</span>`;

  return `
    <tr style="background-color: ${rowBg}; border-bottom: 1px solid #E2E8F0; font-size: 10px;">
      <td style="padding: 6px 6px; font-weight: 700; color: #334155; white-space: nowrap;">${tx.date}</td>
      <td style="padding: 6px 6px;">
        <div style="font-weight: 700; color: #0F172A; line-height: 1.2;">${tx.title}</div>
        ${tx.description ? `<div style="font-size: 8.5px; color: #64748B; margin-top: 1px; font-style: italic;">${tx.description}</div>` : ''}
      </td>
      <td style="padding: 6px 6px; text-align: center;">${typeBadge}</td>
      <td style="padding: 6px 6px; text-align: center; color: #475569; font-size: 9px; font-weight: 600;">${tx.paymentMethod}</td>
      <td style="padding: 6px 6px; text-align: right;">${incCell}</td>
      <td style="padding: 6px 6px; text-align: right;">${expCell}</td>
      <td style="padding: 6px 6px; text-align: right;">${wthCell}</td>
      <td style="padding: 6px 6px; text-align: right; font-weight: 800; color: #0F172A;">${formatCurrency(tx.runningBalance)}</td>
    </tr>
  `;
}

/**
 * Generate full A4 multi-page jsPDF document from statement data
 */
export async function generateBankStatementPdfDocument(statementData) {
  const {
    account,
    dateRange,
    generatedAt,
    openingBalance,
    totalIncome,
    totalExpense,
    totalWithdrawals,
    closingBalance,
    transactions
  } = statementData;

  const timestampFormatted = new Date(generatedAt).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });

  const pagesCanvases = [];

  // Rows per page calculation:
  // Page 1 contains branding header, summary cards, and up to 14 transactions.
  // Subsequent pages contain compact sub-page header, repeated table header, and up to 20 transactions.
  const FIRST_PAGE_LIMIT = 14;
  const SUBSEQUENT_PAGE_LIMIT = 20;

  const totalTxs = transactions.length;
  let txChunks = [];

  if (totalTxs === 0) {
    txChunks = [[]];
  } else if (totalTxs <= FIRST_PAGE_LIMIT) {
    txChunks = [transactions];
  } else {
    txChunks.push(transactions.slice(0, FIRST_PAGE_LIMIT));
    let start = FIRST_PAGE_LIMIT;
    while (start < totalTxs) {
      txChunks.push(transactions.slice(start, start + SUBSEQUENT_PAGE_LIMIT));
      start += SUBSEQUENT_PAGE_LIMIT;
    }
  }

  const totalPages = txChunks.length;

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const isFirstPage = pageIdx === 0;
    const pageChunk = txChunks[pageIdx];
    const pageContainer = createPageContainer();

    if (isFirstPage) {
      // PAGE 1: FULL BRANDING + SUMMARY CARDS + INITIAL TRANSACTIONS
      pageContainer.innerHTML = `
        <div style="display: flex; flex-direction: column; gap: 14px;">
          <!-- MAIN HEADER -->
          <div style="background: linear-gradient(135deg, #0F172A 0%, #1E293B 100%); border-radius: 12px; padding: 18px 22px; color: #FFFFFF; display: flex; justify-content: space-between; align-items: center; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.15);">
            <div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span style="background: #3B82F6; color: #FFFFFF; font-size: 11px; font-weight: 900; padding: 2px 7px; border-radius: 5px; letter-spacing: 0.5px;">CASHLY</span>
                <span style="font-size: 16px; font-weight: 800; letter-spacing: 0.3px;">BANK ACCOUNT STATEMENT</span>
              </div>
              <div style="font-size: 18px; font-weight: 800; margin-top: 6px; color: #F8FAFC;">
                ${account.name}
              </div>
            </div>
            <div style="text-align: right;">
              <div style="font-size: 10px; text-transform: uppercase; color: #94A3B8; font-weight: 700; letter-spacing: 0.5px;">Statement Period</div>
              <div style="font-size: 13px; font-weight: 800; color: #FFFFFF; margin-top: 2px;">
                ${dateRange.label}
              </div>
              <div style="font-size: 9.5px; color: #CBD5E1; margin-top: 3px;">
                Generated: ${timestampFormatted}
              </div>
            </div>
          </div>

          <!-- ACCOUNT FINANCIAL SUMMARY 5-CARD SECTION -->
          <div style="display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px;">
            <div style="background-color: #F8FAFC; border: 1.5px solid #E2E8F0; border-radius: 10px; padding: 10px 8px; text-align: center;">
              <div style="font-size: 9.5px; font-weight: 800; color: #64748B; text-transform: uppercase;">Opening Balance</div>
              <div style="font-size: 14px; font-weight: 800; color: #1E293B; margin-top: 4px;">
                ${formatCurrency(openingBalance)}
              </div>
            </div>

            <div style="background-color: #F0FDF4; border: 1.5px solid #BBF7D0; border-radius: 10px; padding: 10px 8px; text-align: center;">
              <div style="font-size: 9.5px; font-weight: 800; color: #16A34A; text-transform: uppercase;">+ Total Income</div>
              <div style="font-size: 14px; font-weight: 800; color: #16A34A; margin-top: 4px;">
                ${formatCurrency(totalIncome)}
              </div>
            </div>

            <div style="background-color: #FEF2F2; border: 1.5px solid #FECACA; border-radius: 10px; padding: 10px 8px; text-align: center;">
              <div style="font-size: 9.5px; font-weight: 800; color: #DC2626; text-transform: uppercase;">- Total Expenses</div>
              <div style="font-size: 14px; font-weight: 800; color: #DC2626; margin-top: 4px;">
                ${formatCurrency(totalExpense)}
              </div>
            </div>

            <div style="background-color: #EEF2FF; border: 1.5px solid #C7D2FE; border-radius: 10px; padding: 10px 8px; text-align: center;">
              <div style="font-size: 9.5px; font-weight: 800; color: #4338CA; text-transform: uppercase;">- Withdrawals</div>
              <div style="font-size: 14px; font-weight: 800; color: #4338CA; margin-top: 4px;">
                ${formatCurrency(totalWithdrawals)}
              </div>
            </div>

            <div style="background: linear-gradient(135deg, #0F172A 0%, #1E293B 100%); border-radius: 10px; padding: 10px 8px; text-align: center; color: #FFFFFF;">
              <div style="font-size: 9.5px; font-weight: 800; color: #94A3B8; text-transform: uppercase;">Closing Balance</div>
              <div style="font-size: 14px; font-weight: 800; color: #FFFFFF; margin-top: 4px;">
                ${formatCurrency(closingBalance)}
              </div>
            </div>
          </div>

          <!-- TRANSACTION TABLE SECTION -->
          <div style="margin-top: 4px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
              <div style="font-size: 11.5px; font-weight: 800; color: #0F172A; text-transform: uppercase; letter-spacing: 0.3px;">
                Transactions Record (${totalTxs} Records)
              </div>
              <div style="font-size: 9.5px; color: #64748B; font-weight: 600;">
                Chronological Order (Oldest to Newest)
              </div>
            </div>

            <table style="width: 100%; border-collapse: collapse;">
              <thead>
                ${renderTableHeaderHtml()}
              </thead>
              <tbody>
                ${pageChunk.length === 0
                  ? `<tr><td colspan="8" style="padding: 28px 12px; text-align: center; color: #64748B; font-weight: 600; font-size: 11px;">No transactions recorded for this period.</td></tr>`
                  : pageChunk.map((tx, idx) => renderTransactionRowHtml(tx, idx)).join('')
                }
              </tbody>
            </table>
          </div>
        </div>

        <!-- FOOTER -->
        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 9px; color: #94A3B8; border-top: 1px solid #E2E8F0; padding-top: 8px;">
          <div>Cashly Financial Management • Confirmed Bank Record</div>
          <div>Page 1 of ${totalPages}</div>
        </div>
      `;
    } else {
      // SUBSEQUENT PAGES: COMPACT HEADER + REPEATED TABLE HEADER
      pageContainer.innerHTML = `
        <div style="display: flex; flex-direction: column; gap: 10px;">
          <!-- SUB-PAGE COMPACT HEADER -->
          <div style="background: #0F172A; border-radius: 8px; padding: 10px 18px; color: #FFFFFF; display: flex; justify-content: space-between; align-items: center;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="background: #3B82F6; color: #FFFFFF; font-size: 10px; font-weight: 900; padding: 1px 6px; border-radius: 4px;">CASHLY</span>
              <span style="font-size: 13px; font-weight: 800;">${account.name} — Statement (Contd.)</span>
            </div>
            <div style="font-size: 11px; font-weight: 700; color: #CBD5E1;">
              ${dateRange.label}
            </div>
          </div>

          <!-- REPEATED TABLE -->
          <table style="width: 100%; border-collapse: collapse; margin-top: 4px;">
            <thead>
              ${renderTableHeaderHtml()}
            </thead>
            <tbody>
              ${pageChunk.map((tx, idx) => renderTransactionRowHtml(tx, (pageIdx * SUBSEQUENT_PAGE_LIMIT) + idx)).join('')}
            </tbody>
          </table>
        </div>

        <!-- FOOTER -->
        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 9px; color: #94A3B8; border-top: 1px solid #E2E8F0; padding-top: 8px;">
          <div>Cashly Financial Management • Generated ${timestampFormatted}</div>
          <div>Page ${pageIdx + 1} of ${totalPages}</div>
        </div>
      `;
    }

    pagesCanvases.push(await renderElementToCanvas(pageContainer));
  }

  // Compose all rendered canvases into standard A4 jsPDF
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  for (let i = 0; i < pagesCanvases.length; i++) {
    if (i > 0) doc.addPage();
    const imgData = pagesCanvases[i].toDataURL('image/jpeg', 0.95);
    doc.addImage(imgData, 'JPEG', 0, 0, pageWidth, pageHeight, undefined, 'FAST');
  }

  return doc;
}
