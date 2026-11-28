const SHEET_NAME = 'Fees';
const HEADERS = ['Receipt No', 'Date', 'Student Name', 'Parent Name', 'Phone', 'Course', 'Batch', 'Fee Period', 'Amount', 'Payment Mode', 'Balance Due', 'Collected By', 'Remarks'];
const STATUS_COL = HEADERS.length + 1; // Column N (14) tracks receipt status (blank/Active vs Reverted)

function ensureStatusHeader(sheet) {
  const headerVal = String(sheet.getRange(1, STATUS_COL).getDisplayValue() || '').trim();
  if (!headerVal) {
    sheet.getRange(1, STATUS_COL).setValue('Status');
  }
}

function isVoidReceiptStatus(val) {
  const clean = String(val == null ? '' : val).trim().toLowerCase();
  return clean === 'reverted' || clean === 'void';
}

function jsonOutput(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function expectedSecret() {
  return PropertiesService.getScriptProperties().getProperty('SHEET_SECRET') || '';
}

function ensureSheet() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error('Bind this Apps Script project to the fee spreadsheet.');
  let sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = spreadsheet.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) sheet.appendRow(HEADERS);
  return sheet;
}

function validSecret(provided) {
  const expected = expectedSecret();
  if (!expected || !provided) return false;
  const expectedDigest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, expected);
  const providedDigest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(provided));
  let difference = 0;
  for (let i = 0; i < expectedDigest.length; i++) difference |= expectedDigest[i] ^ providedDigest[i];
  return difference === 0;
}

function cleanCell(value, maxLength) {
  const text = String(value == null ? '' : value).trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, maxLength);
  return /^[=@]/.test(text) ? "'" + text : text;
}

function doPost(e) {
  let lock;
  try {
    const data = JSON.parse(e && e.postData && e.postData.contents || '{}');
    if (!validSecret(data.secret)) return jsonOutput({ok: false, message: 'Unauthorized request.'});

    const action = String(data.action || '').trim().toLowerCase();
    if (action === 'revert') {
      const targetReceipt = cleanCell(data.receiptNo, 50);
      if (!targetReceipt) {
        return jsonOutput({ok: false, code: 'RECEIPT_REQUIRED', message: 'Receipt number is required to revert.'});
      }
      lock = LockService.getScriptLock();
      lock.waitLock(30000);
      const sheet = ensureSheet();
      const lastRow = sheet.getLastRow();
      if (lastRow < 2) {
        return jsonOutput({ok: false, code: 'RECEIPT_NOT_FOUND', message: 'Receipt ' + targetReceipt + ' was not found.'});
      }
      const receiptCells = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
      const targetUpper = targetReceipt.toUpperCase();
      let foundRow = -1;
      let foundReceiptNo = targetReceipt;
      for (let i = 0; i < receiptCells.length; i++) {
        const cellVal = String(receiptCells[i][0] || '').trim();
        if (cellVal.toUpperCase() === targetUpper) {
          foundRow = i + 2;
          foundReceiptNo = cellVal;
          break;
        }
      }
      if (foundRow === -1) {
        return jsonOutput({ok: false, code: 'RECEIPT_NOT_FOUND', message: 'Receipt ' + targetReceipt + ' was not found.'});
      }
      ensureStatusHeader(sheet);
      const currentStatus = String(sheet.getRange(foundRow, STATUS_COL).getDisplayValue() || '').trim();
      if (isVoidReceiptStatus(currentStatus)) {
        return jsonOutput({ok: true, receiptNo: foundReceiptNo, status: currentStatus, alreadyReverted: true});
      }
      sheet.getRange(foundRow, STATUS_COL).setValue('Reverted');
      return jsonOutput({ok: true, receiptNo: foundReceiptNo, status: 'Reverted'});
    }

    const studentName = cleanCell(data.studentName, 100);
    const phone = String(data.phone == null ? '' : data.phone).trim().replace(/^['"]+/, '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 30);
    const amount = Number(data.amount);
    const phoneDigits = (phone.match(/[0-9]/g) || []).length;
    const isPhoneValid = (/^\+?[0-9\s()-]{8,25}$/.test(phone) || /^\+?[0-9-]+$/.test(phone)) && phoneDigits >= 8 && phoneDigits <= 16;
    if (!studentName || !isPhoneValid || !isFinite(amount) || amount <= 0) {
      return jsonOutput({ok: false, message: 'Student name, valid phone and amount are required.'});
    }

    lock = LockService.getScriptLock();
    lock.waitLock(30000);
    const sheet = ensureSheet();
    const year = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy');
    const prefix = 'MJM-' + year + '-';
    const lastRow = sheet.getLastRow();
    const receiptCells = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues() : [];
    let sequence = 0;
    receiptCells.forEach(function(row) {
      const match = String(row[0]).match(new RegExp('^' + prefix + '(\\d+)$'));
      if (match) sequence = Math.max(sequence, Number(match[1]));
    });
    const receiptNo = prefix + String(sequence + 1).padStart(4, '0');
    const record = {
      receiptNo: receiptNo,
      date: cleanCell(data.date, 10),
      studentName: studentName,
      parentName: cleanCell(data.parentName, 100),
      phone: phone,
      course: cleanCell(data.course, 30),
      batch: cleanCell(data.batch, 80),
      feePeriod: cleanCell(data.feePeriod, 50),
      amount: Number(amount.toFixed(2)),
      paymentMode: cleanCell(data.paymentMode, 30),
      balanceDue: Number(data.balanceDue || 0),
      collectedBy: cleanCell(data.collectedBy, 100),
      remarks: cleanCell(data.remarks, 500)
    };
    const sheetPhone = /^[=+\-@]/.test(record.phone) ? "'" + record.phone : record.phone;
    sheet.appendRow([record.receiptNo, "'" + record.date, record.studentName, record.parentName, sheetPhone, record.course, record.batch, record.feePeriod, record.amount, record.paymentMode, record.balanceDue, record.collectedBy, record.remarks]);
    return jsonOutput({ok: true, receiptNo: receiptNo, record: record});
  } catch (error) {
    return jsonOutput({ok: false, message: 'Could not save the fee record. Please retry.'});
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
}

function doGet(e) {
  try {
    const params = e && e.parameter || {};
    if (!validSecret(params.secret)) return jsonOutput({ok: false, message: 'Unauthorized request.'});
    const sheet = ensureSheet();
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return jsonOutput({ok: true, records: []});
    const numCols = Math.max(HEADERS.length, sheet.getLastColumn());
    const values = sheet.getRange(2, 1, lastRow - 1, numCols).getDisplayValues();
    const search = String(params.search || '').trim().toLowerCase();
    const date = String(params.date || '').trim();
    const records = values.map(function(row) {
      return {
        receiptNo: row[0], date: row[1], studentName: row[2], parentName: row[3], phone: row[4],
        course: row[5], batch: row[6], feePeriod: row[7], amount: Number(String(row[8]).replace(/,/g, '')) || 0,
        paymentMode: row[9], balanceDue: Number(String(row[10]).replace(/,/g, '')) || 0, collectedBy: row[11], remarks: row[12],
        status: numCols >= STATUS_COL ? String(row[STATUS_COL - 1] || '').trim() : ''
      };
    }).filter(function(record) {
      if (isVoidReceiptStatus(record.status)) return false;
      const matchesSearch = !search || [record.receiptNo, record.studentName, record.parentName, record.phone].join(' ').toLowerCase().indexOf(search) !== -1;
      const matchesDate = !date || record.date === date;
      return matchesSearch && matchesDate;
    }).reverse();
    return jsonOutput({ok: true, records: records});
  } catch (error) {
    return jsonOutput({ok: false, message: 'Could not read fee history.'});
  }
}
