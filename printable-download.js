// Printable Library: asks the getPrintableDownload Cloud Function for a PDF and saves it.
// The function decides who may download; nothing here grants access.
import { functions } from './firebase-config.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js';

export async function downloadPrintable(id) {
  const result = await httpsCallable(functions, 'getPrintableDownload')({ id });
  const { data, fileName, contentType } = result.data;
  const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: contentType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser time to start saving before releasing the file.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// A coarse, fixed reason for analytics (never the message text). Values match the approved `reason` list.
export function downloadDenialReason(error) {
  switch (error?.code) {
    case 'functions/permission-denied': return 'plus_required';
    case 'functions/unauthenticated': return 'sign_in';
    case 'functions/resource-exhausted':
    case 'functions/aborted': return 'limit';
    case 'functions/not-found': return 'unavailable';
    default: return 'error';
  }
}

// A short, plain message for the preview window.
export function downloadErrorMessage(error) {
  switch (error?.code) {
    case 'functions/unauthenticated':
      return 'Please sign in again to download this PDF.';
    case 'functions/permission-denied':
      return 'This printable requires Plus or Plus Family.';
    case 'functions/resource-exhausted':
      return 'You have reached today\'s download limit. Please try again tomorrow.';
    case 'functions/aborted':
      return 'Many downloads were started at once. Please try again in a moment.';
    case 'functions/not-found':
      return 'This PDF is not available for download yet.';
    default:
      return 'We could not download this PDF. Please try again.';
  }
}
