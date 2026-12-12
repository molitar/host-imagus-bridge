"use strict";
(() => {
 const logEl = document.getElementById('log');
 const feedback = document.getElementById('copy-diags-feedback');
 const copy = document.getElementById('copy-diags');
 const clear = document.getElementById('clear-diags');
 copy.addEventListener('click', async () => {
   const text = logEl.textContent || '';
   if (!text.trim()) { feedback.textContent='Nothing to copy'; return; }
   try {
     await navigator.clipboard.writeText(text);
     feedback.textContent='Copied '+(window.hibRunNumber||0)+' test run(s)';
   } catch (e) {
     // Clipboard permissions vary by Firefox/Floorp context. Provide manual fallback.
     const selection=window.getSelection(); const range=document.createRange();
     range.selectNodeContents(logEl);selection.removeAllRanges();selection.addRange(range);
     feedback.textContent='Clipboard blocked: diagnostic text selected. Press Ctrl+C.';
   }
 });
 clear.addEventListener('click', () => {
   if (document.getElementById('start').disabled) {
     feedback.textContent='Finish or Stop the current test before clearing.';
     return;
   }
   logEl.textContent=''; window.hibRunNumber=0;
   feedback.textContent='Diagnostics cleared';
 });
})();
