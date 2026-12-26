/* Fetch version 2's Python and libraries while a member is still choosing, so it opens sooner. */
window.preloadLeaseEngine = function () {
  if (window.leasePreload || navigator.connection?.saveData) return;
  const worker = window.leasePreload = new Worker("v2/worker.js");
  worker.onmessage = ({ data }) => { if (!data.progress) worker.terminate(); };
  worker.postMessage({ cmd: "warm", id: 1 });
};
