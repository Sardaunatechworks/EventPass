// ============================================================
// EventPass: src/services/attendance.service.js
// Attendance recording, check-in operations, gates, and offline sync
// ============================================================
import { supabase } from './supabase.js';
import { AuditService } from './audit.service.js';
import { Config } from '../config.js';

export const AttendanceService = {
  /**
   * Record attendance via QR payload.
   * Delegates to verify-ticket Edge Function or falls back to atomic RPC.
   */
  async checkInByQR(qrPayload, eventId, opts = {}) {
    const { gateId = null, deviceIdentifier = null } = opts;
    const { data: session } = await supabase.auth.getSession();
    const token = session?.session?.access_token;

    try {
      const response = await fetch(
        `${Config.supabase.url}/functions/v1/verify-ticket`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
            'apikey': Config.supabase.anonKey,
          },
          body: JSON.stringify({
            qr_payload: qrPayload,
            event_id: eventId,
            gate_id: gateId,
            device_identifier: deviceIdentifier,
            method: 'qr',
          }),
        }
      );

      if (response.ok) {
        return response.json();
      }
    } catch {
      // If network to Edge Function fails or offline, fall back to direct DB RPC or local handler
    }

    // Direct RPC fallback if function is unreachable or returns non-200
    let ticketCode = qrPayload;
    try {
      const decoded = atob(qrPayload.replace(/\n/g, ''));
      const parsed = JSON.parse(decoded);
      if (parsed.tc) ticketCode = parsed.tc;
    } catch {
      // Plain text ticket code
    }

    return this.checkInByTicket(ticketCode, eventId, {
      method: 'qr',
      gateId,
      deviceIdentifier,
    });
  },

  /**
   * Manual check-in by ticket number (without QR scan).
   * Uses atomic PostgreSQL function checkin_by_ticket.
   */
  async checkInByTicket(ticketNumber, eventId, opts = {}) {
    const { method = 'manual', gateId = null, deviceIdentifier = null, scannedAt = null } = opts;

    const { data, error } = await supabase.rpc('checkin_by_ticket', {
      p_ticket_number: ticketNumber.trim().toUpperCase(),
      p_event_id: eventId,
      p_method: method,
      p_device_info: typeof navigator !== 'undefined' ? navigator.userAgent.substring(0, 200) : null,
      p_gate_id: gateId,
      p_device_identifier: deviceIdentifier,
      p_scanned_at: scannedAt,
    });

    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * List attendance records for an event.
   */
  async listAttendance(eventId, orgId, opts = {}) {
    const { page = 1, pageSize = Config.pagination.defaultPageSize, search } = opts;

    let query = supabase
      .from('attendance')
      .select(`
        *,
        participants(id, first_name, last_name, email),
        registrations(ticket_number),
        event_gates(name)
      `, { count: 'exact' })
      .eq('event_id', eventId)
      .eq('organization_id', orgId)
      .order('checked_in_at', { ascending: false });

    query = query.range((page - 1) * pageSize, page * pageSize - 1);

    const { data, error, count } = await query;
    if (error) throw new Error(error.message);

    return { attendance: data || [], total: count || 0, page, pageSize };
  },

  /**
   * Get real-time attendance count for dashboard/scanner.
   */
  async getAttendanceCount(eventId) {
    const { count, error } = await supabase
      .from('attendance')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', eventId);

    if (error) return 0;
    return count || 0;
  },

  /**
   * Get Operations & Gates Summary
   */
  async getOperationsSummary(eventId) {
    const { data, error } = await supabase.rpc('get_event_operations_summary', {
      p_event_id: eventId,
    });
    if (error) {
      // Fallback if RPC not yet created in remote DB
      const gates = await this.getEventGates(eventId);
      return { gates, device_count: 0, online_checkins: 0, offline_synced_checkins: 0 };
    }
    return data;
  },

  /**
   * Get active gates for an event
   */
  async getEventGates(eventId) {
    const { data, error } = await supabase
      .from('event_gates')
      .select('*')
      .eq('event_id', eventId)
      .order('name', { ascending: true });

    if (error) return [];
    return data || [];
  },

  /**
   * Create an event gate
   */
  async createGate(eventId, orgId, gateData) {
    const { data, error } = await supabase
      .from('event_gates')
      .insert({
        event_id: eventId,
        organization_id: orgId,
        name: gateData.name.trim(),
        code: gateData.code?.trim() || null,
        description: gateData.description?.trim() || null,
        is_active: gateData.is_active !== false,
      })
      .select()
      .single();

    if (error) throw new Error(error.message);
    await AuditService.log(orgId, 'gate.created', 'event_gates', data.id);
    return data;
  },

  /**
   * Update an event gate
   */
  async updateGate(gateId, orgId, updates) {
    const { data, error } = await supabase
      .from('event_gates')
      .update(updates)
      .eq('id', gateId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    await AuditService.log(orgId, 'gate.updated', 'event_gates', gateId);
    return data;
  },

  /**
   * Check if a participant is already checked in.
   */
  async isCheckedIn(registrationId) {
    const { data } = await supabase
      .from('attendance')
      .select('id, checked_in_at')
      .eq('registration_id', registrationId)
      .maybeSingle();

    return data;
  },

  /**
   * Remove an attendance record (undo check-in). Admin only.
   */
  async removeCheckIn(attendanceId, orgId) {
    const { error } = await supabase
      .from('attendance')
      .delete()
      .eq('id', attendanceId)
      .eq('organization_id', orgId);

    if (error) throw new Error(error.message);

    await AuditService.log(orgId, 'attendance.removed', 'attendance', attendanceId);
  },

  /**
   * Subscribe to real-time attendance updates for an event.
   */
  subscribeToAttendance(eventId, callback) {
    const channel = supabase
      .channel(`attendance:${eventId}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'attendance',
        filter: `event_id=eq.${eventId}`,
      }, (payload) => {
        callback(payload.new);
      })
      .subscribe();

    return channel;
  },

  /**
   * Export attendance as CSV-ready data.
   */
  async exportAttendance(eventId, orgId) {
    const { data, error } = await supabase
      .from('attendance')
      .select(`
        checked_in_at, check_in_method, sync_status, scanned_at,
        participants(first_name, last_name, email, phone),
        registrations(ticket_number),
        event_gates(name)
      `)
      .eq('event_id', eventId)
      .eq('organization_id', orgId)
      .order('checked_in_at', { ascending: true });

    if (error) throw new Error(error.message);
    return data || [];
  },
};

export default AttendanceService;
