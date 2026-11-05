import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { formatDailyDateDisplay, formatDateRangeDisplay } from './dateUtils';

/**
 * Format currency with Indian grouping (e.g. ₹1,25,000)
 */
function formatCurrency(amount) {
  const num = Math.abs(parseFloat(amount) || 0);
  return '₹' + num.toLocaleString('en-IN');
}

/**
 * Helper to render an HTML DOM element to a high-DPI canvas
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
function renderTableHeaderHtml(isTamil) {
  return `
    <tr style="background-color: #0F172A; color: #FFFFFF; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px;">
      <th style="padding: 8px 10px; text-align: left; width: 18%; border-top-left-radius: 6px;">${isTamil ? 'தேதி' : 'Date'}</th>
      <th style="padding: 8px 10px; text-align: left; width: 36%;">${isTamil ? 'பரிவர்த்தனை பெயர் / விவரம்' : 'Transaction Name / Details'}</th>
      <th style="padding: 8px 10px; text-align: center; width: 16%;">${isTamil ? 'வகை' : 'Type'}</th>
      <th style="padding: 8px 10px; text-align: center; width: 14%;">${isTamil ? 'முறை' : 'Method'}</th>
      <th style="padding: 8px 10px; text-align: right; width: 16%; border-top-right-radius: 6px;">${isTamil ? 'தொகை' : 'Amount'}</th>
    </tr>
  `;
}

/**
 * Render single transaction row
 */
function renderTransactionRowHtml(tx, index, isTamil) {
  const isEven = index % 2 === 0;
  const rowBg = isEven ? '#FFFFFF' : '#F8FAFC';
  const isInc = tx.type === 'INCOME';

  const typeBadge = isInc
    ? `<span style="background: #DCFCE7; color: #15803D; padding: 2.5px 7px; border-radius: 4px; font-weight: 800; font-size: 9px; letter-spacing: 0.3px;">${isTamil ? 'வருமானம்' : 'INCOME'}</span>`
    : `<span style="background: #FEE2E2; color: #B91C1C; padding: 2.5px 7px; border-radius: 4px; font-weight: 800; font-size: 9px; letter-spacing: 0.3px;">${isTamil ? 'செலவு' : 'EXPENSE'}</span>`;

  let methodLabel = tx.paymentMethod || 'Cash';
  if (methodLabel === 'UPI') methodLabel = '📱 UPI';
  else if (methodLabel === 'CASH') methodLabel = `💵 ${isTamil ? 'ரொக்கம்' : 'Cash'}`;

  const dateFormatted = formatDailyDateDisplay(tx.date, isTamil ? 'ta' : 'en');
  const txName = tx.transactionName || tx.name || (isTamil ? 'பெயரிடப்படாத பரிவர்த்தனை' : 'Unnamed Transaction');
  const hasDesc = Boolean(typeof tx.description === 'string' && tx.description.trim());

  return `
    <tr style="background-color: ${rowBg}; border-bottom: 1px solid #E2E8F0; font-size: 10.5px;">
      <td style="padding: 8px 10px; font-weight: 700; color: #334155; white-space: nowrap;">${dateFormatted}</td>
      <td style="padding: 8px 10px; font-weight: 700; color: #0F172A; word-break: break-word;">
        <div>${escapeHtml(txName)}</div>
        ${hasDesc ? `<div style="font-size: 9px; color: #64748B; font-weight: 500; margin-top: 1px;">${escapeHtml(tx.description.trim())}</div>` : ''}
      </td>
      <td style="padding: 8px 10px; text-align: center;">${typeBadge}</td>
      <td style="padding: 8px 10px; text-align: center; font-weight: 600; color: #475569; font-size: 9.5px;">${escapeHtml(methodLabel)}</td>
      <td style="padding: 8px 10px; text-align: right; font-weight: 800; font-size: 11px; color: ${isInc ? '#16A34A' : '#DC2626'}; white-space: nowrap;">
        ${isInc ? '+' : '-'}${formatCurrency(tx.amount)}
      </td>
    </tr>
  `;
}

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Generates a complete, multi-page Transaction Summary PDF Document
 *
 * @param {Object} options
 * @param {Object} options.summaryData - Calculated summary data { count, totalIncome, totalExpense, net, transactions }
 * @param {Object} options.summaryMeta - Meta details { name, from, to }
 * @param {Object} options.user - User profile { fullName, email }
 * @param {string} options.language - 'en' | 'ta'
 * @returns {Promise<{ doc: jsPDF, filename: string, filenameBase: string }>}
 */
export async function generateTransactionSummaryPdfDocument({
  summaryData,
  summaryMeta,
  user,
  language = 'en'
}) {
  const isTamil = language === 'ta';
  const fromDate = summaryMeta?.from || '';
  const toDate = summaryMeta?.to || '';
  const filterName = (summaryMeta?.name || '').trim();

  const transactions = summaryData?.transactions || [];
  const count = summaryData?.count || transactions.length;
  const totalIncome = summaryData?.totalIncome || 0;
  const totalExpense = summaryData?.totalExpense || 0;
  const net = summaryData?.net || (totalIncome - totalExpense);

  const dateRangeLabel = formatDateRangeDisplay(fromDate, toDate, language);
  const nowFormatted = new Date().toLocaleString(isTamil ? 'ta-IN' : 'en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short'
  });

  const cleanNameForFile = filterName
    ? filterName.replace(/[^a-zA-Z0-9_\u0B80-\u0BFF]/g, '_').substring(0, 25)
    : 'All';
  const filenameBase = `Cashly_Transaction_Summary_${cleanNameForFile}_${fromDate}_to_${toDate}`;
  const filename = `${filenameBase}.pdf`;

  // Pagination Chunking
  // Page 1 contains Header & Financial Overview Summary cards (~13 rows)
  // Subsequent pages contain compact Header & Table (~20 rows)
  const ROWS_PAGE_1 = 13;
  const ROWS_OTHER_PAGES = 20;

  const pagesChunks = [];
  if (transactions.length === 0) {
    pagesChunks.push([]);
  } else {
    pagesChunks.push(transactions.slice(0, ROWS_PAGE_1));
    let startIdx = ROWS_PAGE_1;
    while (startIdx < transactions.length) {
      pagesChunks.push(transactions.slice(startIdx, startIdx + ROWS_OTHER_PAGES));
      startIdx += ROWS_OTHER_PAGES;
    }
  }

  const totalPages = pagesChunks.length;
  const pagesCanvases = [];

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const isFirstPage = pageIdx === 0;
    const pageTxs = pagesChunks[pageIdx];
    const pageContainer = createPageContainer();

    // Top Section
    const topSection = document.createElement('div');

    if (isFirstPage) {
      topSection.innerHTML = `
        <!-- BRAND & HEADER -->
        <div style="display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0F172A; padding-bottom: 14px; margin-bottom: 14px;">
          <div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <div style="background-color: #0F172A; color: #FFFFFF; font-weight: 900; font-size: 15px; padding: 4px 10px; border-radius: 6px; letter-spacing: 1px;">
                CASHLY
              </div>
              <span style="font-size: 11px; font-weight: 700; color: #64748B;">Money Tracker</span>
            </div>
            <h1 style="font-size: 20px; font-weight: 900; color: #0F172A; margin: 8px 0 2px 0;">
              ${isTamil ? 'பரிவர்த்தனை சுருக்க அறிக்கை' : 'TRANSACTION SUMMARY REPORT'}
            </h1>
            <div style="font-size: 12px; font-weight: 700; color: #4338CA;">
              ${filterName ? `<span>${escapeHtml(filterName)}</span> &nbsp;•&nbsp; ` : ''}
              <span>${escapeHtml(dateRangeLabel)}</span>
            </div>
          </div>
          <div style="text-align: right; font-size: 10px; color: #64748B; font-weight: 600;">
            <div>${user?.fullName ? `<strong>${escapeHtml(user.fullName)}</strong>` : ''}</div>
            <div>${user?.email ? escapeHtml(user.email) : ''}</div>
            <div style="margin-top: 4px; color: #94A3B8;">${nowFormatted}</div>
          </div>
        </div>

        <!-- SUMMARY CARDS GRID -->
        <div style="display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 10px; margin-bottom: 16px;">
          <!-- Count -->
          <div style="background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px; padding: 10px; text-align: center;">
            <div style="font-size: 9px; font-weight: 800; color: #64748B; text-transform: uppercase;">
              ${isTamil ? 'பரிவர்த்தனைகள்' : 'TRANSACTIONS'}
            </div>
            <div style="font-size: 18px; font-weight: 900; color: #0F172A; margin-top: 2px;">
              ${count}
            </div>
          </div>

          <!-- Total Income -->
          <div style="background: #F0FDF4; border: 1px solid #BBF7D0; border-radius: 8px; padding: 10px; text-align: center;">
            <div style="font-size: 9px; font-weight: 800; color: #15803D; text-transform: uppercase;">
              ${isTamil ? 'மொத்த வருமானம்' : 'TOTAL INCOME'}
            </div>
            <div style="font-size: 18px; font-weight: 900; color: #16A34A; margin-top: 2px;">
              ${formatCurrency(totalIncome)}
            </div>
          </div>

          <!-- Total Expense -->
          <div style="background: #FEF2F2; border: 1px solid #FECACA; border-radius: 8px; padding: 10px; text-align: center;">
            <div style="font-size: 9px; font-weight: 800; color: #B91C1C; text-transform: uppercase;">
              ${isTamil ? 'மொத்த செலவு' : 'TOTAL EXPENSE'}
            </div>
            <div style="font-size: 18px; font-weight: 900; color: #DC2626; margin-top: 2px;">
              ${formatCurrency(totalExpense)}
            </div>
          </div>

          <!-- Net Balance -->
          <div style="background: ${net >= 0 ? '#EEF2FF' : '#FEF2F2'}; border: 1px solid ${net >= 0 ? '#C7D2FE' : '#FECACA'}; border-radius: 8px; padding: 10px; text-align: center;">
            <div style="font-size: 9px; font-weight: 800; color: ${net >= 0 ? '#4338CA' : '#B91C1C'}; text-transform: uppercase;">
              ${isTamil ? 'நிகரத் தொகை' : 'NET BALANCE'}
            </div>
            <div style="font-size: 18px; font-weight: 900; color: ${net >= 0 ? '#4338CA' : '#DC2626'}; margin-top: 2px;">
              ${net >= 0 ? '+' : ''}${formatCurrency(net)}
            </div>
          </div>
        </div>
      `;
    } else {
      // Compact Header on Continuation Pages
      topSection.innerHTML = `
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1.5px solid #0F172A; padding-bottom: 8px; margin-bottom: 12px;">
          <div>
            <span style="font-weight: 900; font-size: 13px; color: #0F172A;">
              CASHLY — ${isTamil ? 'பரிவர்த்தனை சுருக்கம்' : 'TRANSACTION SUMMARY'}
            </span>
            <span style="font-size: 11px; color: #64748B; margin-left: 8px;">
              (${escapeHtml(dateRangeLabel)})
            </span>
          </div>
          <div style="font-size: 10px; color: #64748B; font-weight: 700;">
            ${filterName ? escapeHtml(filterName) : ''}
          </div>
        </div>
      `;
    }

    // Table Container
    const tableContainer = document.createElement('div');
    tableContainer.style.flex = '1';

    if (pageTxs.length === 0) {
      tableContainer.innerHTML = `
        <div style="padding: 40px 20px; text-align: center; background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px; color: #64748B; font-size: 13px; font-weight: 600;">
          ${isTamil ? 'இந்த தேதி வரம்பில் பொருந்தும் பரிவர்த்தனைகள் எதுவும் இல்லை.' : 'No matching transactions found for this date range.'}
        </div>
      `;
    } else {
      const rowsHtml = pageTxs
        .map((tx, idx) => renderTransactionRowHtml(tx, (isFirstPage ? 0 : ROWS_PAGE_1) + idx, isTamil))
        .join('');

      tableContainer.innerHTML = `
        <table style="width: 100%; border-collapse: collapse; border: 1px solid #E2E8F0; border-radius: 6px; overflow: hidden;">
          <thead>
            ${renderTableHeaderHtml(isTamil)}
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      `;
    }

    topSection.appendChild(tableContainer);
    pageContainer.appendChild(topSection);

    // Footer on Every Page
    const footer = document.createElement('div');
    footer.style.display = 'flex';
    footer.style.justifyContent = 'space-between';
    footer.style.alignItems = 'center';
    footer.style.borderTop = '1px solid #E2E8F0';
    footer.style.paddingTop = '8px';
    footer.style.fontSize = '9px';
    footer.style.color = '#94A3B8';
    footer.style.fontWeight = '600';

    footer.innerHTML = `
      <div>Cashly • ${isTamil ? 'உங்கள் பணம், எளிய நிர்வாகம்' : 'Your money, simply managed'}</div>
      <div>${isTamil ? `பக்கம் ${pageIdx + 1} / ${totalPages}` : `Page ${pageIdx + 1} of ${totalPages}`}</div>
    `;

    pageContainer.appendChild(footer);
    pagesCanvases.push(await renderElementToCanvas(pageContainer));
  }

  // Compose rendered canvases into standard A4 jsPDF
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

  return { doc, filename, filenameBase };
}
