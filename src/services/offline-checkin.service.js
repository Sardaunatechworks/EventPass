// ============================================================
// EventPass V2: src/services/offline-checkin.service.js
// Client-Side Offline Check-In Engine with IndexedDB Cache,
// Queue Management, Auto-Reconciliation, and Audio Feedback
// ============================================================

import { supabase } from './supabase.js';

const DB_NAME = 'eventpass_offline_v2';
const DB_VERSION = 1;

let _dbPromise = null;

function getDB() {
  if (_dbPromise) return _dbPromise;

  _dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB is not supported in this browser'));
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (e) => {
      const db = e.target.result;

      // Manifest store: Cached tickets for offline verification
      if (!db.objectStoreNames.contains('manifests')) {
        const manifestStore = db.createObjectStore('manifests', { keyPath: 'cache_key' });
        manifestStore.createIndex('event_id', 'event_id', { unique: false });
        manifestStore.createIndex('ticket_number', 'ticket_number', { unique: false });
      }

      // Scan queue store: Scans recorded while offline
      if (!db.objectStoreNames.contains('scan_queue')) {
        const queueStore = db.createObjectStore('scan_queue', { keyPath: 'id', autoIncrement: true });
        queueStore.createIndex('event_id', 'event_id', { unique: false });
        queueStore.createIndex('status', 'status', { unique: false });
        queueStore.createIndex('ticket_number', 'ticket_number', { unique: false });
      }

      // Metadata store: Event manifest timestamps & device info
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return _dbPromise;
}

export const OfflineCheckinService = {
  // Device Identity
  getDeviceId() {
    let id = localStorage.getItem('ep_device_id');
    if (!id) {
      id = 'dev_' + Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
      localStorage.setItem('ep_device_id', id);
    }
    return id;
  },

  getDeviceName() {
    let name = localStorage.getItem('ep_device_name');
    if (!name) {
      const devId = this.getDeviceId();
      name = `Scanner-${devId.substring(devId.length - 4).toUpperCase()}`;
      localStorage.setItem('ep_device_name', name);
    }
    return name;
  },

  setDeviceName(name) {
    if (name) localStorage.setItem('ep_device_name', name.trim());
  },

  isOnline() {
    return navigator.onLine !== false;
  },

  // ============================================================
  // Manifest Management (Download event tickets for offline use)
  // ============================================================
  async downloadEventManifest(eventId) {
    const db = await getDB();

    // Fetch all active registrations with participant info
    const { data: regs, error } = await supabase
      .from('registrations')
      .select(`
        id,
        ticket_number,
        status,
        event_id,
        created_at,
        participants(first_name, last_name, email),
        ticket_types(name)
      `)
      .eq('event_id', eventId)
      .is('deleted_at', null);

    if (error) throw new Error(error.message);

    // Fetch existing attendance to pre-mark already checked in tickets
    const { data: attendance } = await supabase
      .from('attendance')
      .select('registration_id, checked_in_at')
      .eq('event_id', eventId);

    const checkedInMap = new Set((attendance || []).map((a) => a.registration_id));

    return new Promise((resolve, reject) => {
      const tx = db.transaction(['manifests', 'meta'], 'readwrite');
      const manifestStore = tx.objectStore('manifests');
      const metaStore = tx.objectStore('meta');

      let savedCount = 0;
      (regs || []).forEach((reg) => {
        const participant = reg.participants || {};
        const tier = reg.ticket_types || {};
        const isCheckedIn = checkedInMap.has(reg.id);

        manifestStore.put({
          cache_key: `${eventId}_${reg.ticket_number.toUpperCase()}`,
          event_id: eventId,
          ticket_number: reg.ticket_number.toUpperCase(),
          registration_id: reg.id,
          participant_name: `${participant.first_name || ''} ${participant.last_name || ''}`.trim() || 'Attendee',
          participant_email: participant.email || '',
          tier_name: tier.name || 'General Admission',
          status: reg.status,
          is_checked_in: isCheckedIn,
          downloaded_at: new Date().toISOString(),
        });
        savedCount++;
      });

      metaStore.put({
        key: `manifest_meta_${eventId}`,
        event_id: eventId,
        ticket_count: savedCount,
        synced_at: new Date().toISOString(),
      });

      tx.oncomplete = () => resolve({ count: savedCount, synced_at: new Date().toISOString() });
      tx.onerror = () => reject(tx.error);
    });
  },

  async getManifestMetadata(eventId) {
    const db = await getDB();
    return new Promise((resolve) => {
      const tx = db.transaction('meta', 'readonly');
      const store = tx.objectStore('meta');
      const req = store.get(`manifest_meta_${eventId}`);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  },

  // ============================================================
  // Offline Check-In & Local Validation
  // ============================================================
  async checkInOffline(ticketNumber, eventId, gateId = null, method = 'qr') {
    const cleanTicket = ticketNumber.trim().toUpperCase();
    const db = await getDB();

    // 1. Check local manifest
    const manifestItem = await new Promise((resolve) => {
      const tx = db.transaction('manifests', 'readonly');
      const store = tx.objectStore('manifests');
      const req = store.get(`${eventId}_${cleanTicket}`);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });

    // 2. Check local queued scans to prevent duplicates on THIS device
    const queuedItems = await this.getQueuedScans(eventId);
    const existingInQueue = queuedItems.find(
      (item) => item.ticket_number === cleanTicket && (item.status === 'queued' || item.status === 'synced')
    );

    if (existingInQueue) {
      this.playAudioAlert('warning');
      return {
        success: false,
        error: 'ALREADY_SCANNED_LOCALLY',
        message: 'Ticket already scanned on this device',
        scanned_at: existingInQueue.scanned_at,
        participant_name: existingInQueue.participant_name || manifestItem?.participant_name || 'Attendee',
      };
    }

    if (manifestItem?.is_checked_in) {
      this.playAudioAlert('warning');
      return {
        success: false,
        error: 'ALREADY_CHECKED_IN',
        message: 'Ticket was marked as checked-in during last manifest download',
        participant_name: manifestItem.participant_name,
      };
    }

    if (manifestItem && manifestItem.status !== 'confirmed' && manifestItem.status !== 'pending') {
      this.playAudioAlert('error');
      return {
        success: false,
        error: 'CANCELLED_OR_REFUNDED',
        message: `Ticket is ${manifestItem.status}`,
      };
    }

    // 3. Queue scan locally
    const now = new Date().toISOString();
    const participantName = manifestItem?.participant_name || 'Attendee (Pending Manifest)';
    const tierName = manifestItem?.tier_name || 'General Admission';

    await new Promise((resolve, reject) => {
      const tx = db.transaction('scan_queue', 'readwrite');
      const store = tx.objectStore('scan_queue');
      store.add({
        event_id: eventId,
        gate_id: gateId,
        ticket_number: cleanTicket,
        participant_name: participantName,
        tier_name: tierName,
        method,
        device_identifier: this.getDeviceId(),
        scanned_at: now,
        status: 'queued',
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    this.playAudioAlert('success');

    return {
      success: true,
      offline: true,
      ticket_number: cleanTicket,
      participant_name: participantName,
      tier_name: tierName,
      scanned_at: now,
      message: 'Scanned locally (queued for sync)',
    };
  },

  // ============================================================
  // Queue Management & Server Sync
  // ============================================================
  async getQueuedScans(eventId) {
    const db = await getDB();
    return new Promise((resolve) => {
      const tx = db.transaction('scan_queue', 'readonly');
      const store = tx.objectStore('scan_queue');
      const req = store.getAll();
      req.onsuccess = () => {
        const items = req.result || [];
        const filtered = eventId ? items.filter((i) => i.event_id === eventId) : items;
        resolve(filtered);
      };
      req.onerror = () => resolve([]);
    });
  },

  async getPendingQueueCount(eventId) {
    const items = await this.getQueuedScans(eventId);
    return items.filter((i) => i.status === 'queued').length;
  },

  async syncQueueToServer(eventId, gateId = null) {
    if (!this.isOnline()) {
      return { success: false, reason: 'offline', message: 'Device is offline' };
    }

    const queuedItems = await this.getQueuedScans(eventId);
    const pendingScans = queuedItems.filter((i) => i.status === 'queued');

    if (pendingScans.length === 0) {
      return { success: true, total: 0, synced: 0, conflicts: 0, results: [] };
    }

    const payloadScans = pendingScans.map((scan) => ({
      ticket_number: scan.ticket_number,
      scanned_at: scan.scanned_at,
      method: scan.method || 'qr',
    }));

    const { data: syncResult, error } = await supabase.rpc('process_offline_checkin_batch', {
      p_event_id: eventId,
      p_gate_id: gateId,
      p_device_identifier: this.getDeviceId(),
      p_device_name: this.getDeviceName(),
      p_scans: payloadScans,
    });

    if (error) {
      throw new Error(`Batch sync failed: ${error.message}`);
    }

    // Update queue records in IndexedDB
    const db = await getDB();
    const resultMap = new Map((syncResult.results || []).map((r) => [r.ticket_number, r]));

    await new Promise((resolve, reject) => {
      const tx = db.transaction('scan_queue', 'readwrite');
      const store = tx.objectStore('scan_queue');

      pendingScans.forEach((scan) => {
        const res = resultMap.get(scan.ticket_number);
        if (res) {
          scan.status = res.status === 'synced' ? 'synced' : 'conflict';
          scan.error_message = res.message || null;
          store.put(scan);
        }
      });

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // Notify listeners
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('eventpass:offline_sync_completed', {
          detail: { eventId, syncResult },
        })
      );
    }

    return {
      success: true,
      total: syncResult.total_scans,
      synced: syncResult.synced_count,
      conflicts: syncResult.conflict_count,
      results: syncResult.results,
    };
  },

  async clearCompletedQueue(eventId) {
    const db = await getDB();
    const items = await this.getQueuedScans(eventId);
    const toDelete = items.filter((i) => i.status === 'synced');

    return new Promise((resolve) => {
      const tx = db.transaction('scan_queue', 'readwrite');
      const store = tx.objectStore('scan_queue');
      toDelete.forEach((item) => store.delete(item.id));
      tx.oncomplete = () => resolve(toDelete.length);
      tx.onerror = () => resolve(0);
    });
  },

  // ============================================================
  // Audio & Haptic Feedback (Web Audio API synthesizers)
  // ============================================================
  playAudioAlert(type = 'success') {
    try {
      if (typeof window === 'undefined' || !window.AudioContext && !window.webkitAudioContext) return;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();

      if (type === 'success') {
        // High crisp double tone
        const osc1 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(880, ctx.currentTime); // A5
        osc1.frequency.setValueAtTime(1320, ctx.currentTime + 0.08); // E6
        gain1.gain.setValueAtTime(0.2, ctx.currentTime);
        gain1.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.22);
        osc1.connect(gain1);
        gain1.connect(ctx.destination);
        osc1.start();
        osc1.stop(ctx.currentTime + 0.22);

        if (navigator.vibrate) navigator.vibrate(80);
      } else if (type === 'warning') {
        // Double medium warning buzz
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(440, ctx.currentTime);
        osc.frequency.setValueAtTime(330, ctx.currentTime + 0.12);
        gain.gain.setValueAtTime(0.25, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.3);

        if (navigator.vibrate) navigator.vibrate([120, 80, 120]);
      } else {
        // Low error buzz
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(180, ctx.currentTime);
        gain.gain.setValueAtTime(0.3, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.35);

        if (navigator.vibrate) navigator.vibrate([250, 100, 250]);
      }
    } catch {
      // Audio context may be blocked by autoplay policies until user interacts
    }
  },
};

export default OfflineCheckinService;
