/* Where version 2 keeps the engine's data: a copy in this browser and one in the user's Supabase row.
   Every cloud save names the revision it replaces, so one computer never overwrites another's work. */
window.openStore = async function (client, user, show) {
  const db = await new Promise((ok, no) => {
    const open = indexedDB.open("nz-lease-v2", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("state");
    open.onsuccess = () => { open.result.onversionchange = () => open.result.close(); ok(open.result); };
    open.onerror = () => no(open.error);
  });
  const local = (mode, work) => new Promise((ok, no) => {
    const t = db.transaction("state", mode);
    const request = work(t.objectStore("state"));
    t.oncomplete = () => ok(request.result);
    t.onerror = t.onabort = () => no(t.error);
  });
  const keep = (value, key = user.id) => local("readwrite", s => s.put(value, key));
  const table = () => client.from("lease_v2");
  const encode = bytes => { let s = ""; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };
  const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

  let copy = await local("readonly", s => s.get(user.id));
  if (copy instanceof Uint8Array) copy = { bytes: copy, revision: 0, dirty: true };   // saved before cloud saving existed
  let cloud = true, conflict = false, pending = 0, queue = Promise.resolve();

  async function push() {
    if (!cloud || conflict || !copy || !copy.dirty) return;
    const sending = copy.bytes;
    const revision = copy.revision + 1;
    const row = { user_id: user.id, state: encode(sending), revision, updated_at: new Date().toISOString() };
    show("Saving…");
    const { data, error } = copy.revision === 0
      ? await table().insert(row).select("revision")
      : await table().update(row).eq("user_id", user.id).eq("revision", copy.revision).select("revision");
    if ((error && error.code === "23505") || (!error && !data.length)) {
      conflict = true;
      show("Changed elsewhere: reload", true);
      return;
    }
    if (error) { show("Not in the cloud yet", true); return; }
    copy = { bytes: copy.bytes, revision, dirty: copy.bytes !== sending };
    await keep(copy);
    show("Saved to cloud");
  }
  const send = () => { pending++; queue = queue.then(push).catch(() => show("Not in the cloud yet", true)).finally(() => pending--); return queue; };

  const { data: row, error } = await table().select("state, revision").eq("user_id", user.id).maybeSingle();
  if (error) {
    cloud = false;
    show("Saved on this computer only", true);
  } else if (row && (!copy || row.revision !== copy.revision)) {
    if (copy && copy.dirty) {
      await keep(copy, user.id + ":backup");
      alert("Your leases were changed on another computer. That newer version is open now. A copy of the unsent changes on this computer has been set aside.");
    }
    copy = { bytes: decode(row.state), revision: row.revision, dirty: false };
    await keep(copy);
    show("Saved to cloud");
  } else if (copy) {
    if (!row) { copy.revision = 0; copy.dirty = true; }
    if (copy.dirty) send(); else show("Saved to cloud");
  }

  window.addEventListener("online", send);
  window.addEventListener("beforeunload", event => { if (pending) event.preventDefault(); });

  return {
    state: () => copy && copy.bytes,
    blocked: () => conflict,
    // The data as the Python version last saved it, kept in this browser only.
    setAside: bytes => keep(bytes, user.id + ":python"),
    async save(bytes) {
      copy = { bytes, revision: copy ? copy.revision : 0, dirty: true };
      await keep(copy);
      if (cloud) send(); else show("Saved on this computer only", true);
    },
    // On sign-out, drop this computer's copy once the cloud has everything.
    async leave() {
      await queue;
      if (cloud && copy && !copy.dirty) await local("readwrite", s => s.delete(user.id));
    },
  };
};
