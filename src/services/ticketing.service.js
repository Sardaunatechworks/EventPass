// ============================================================
// EventPass: src/services/ticketing.service.js
// Tiered ticketing, orders, inventory reservations,
// and attendee wallet/transfer services
// ============================================================
import { supabase } from './supabase.js';

export const TicketingService = {
  /**
   * Get all active ticket types for an event.
   * Public-facing (for registration) or organizer-facing (with all states).
   */
  async getTicketTypes(eventId, { includeInactive = false } = {}) {
    let query = supabase
      .from('ticket_types')
      .select('*')
      .eq('event_id', eventId)
      .is('deleted_at', null)
      .order('sort_order', { ascending: true })
      .order('price_minor', { ascending: true });

    if (!includeInactive) {
      query = query.eq('is_active', true);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data || [];
  },

  /**
   * Create a new ticket tier for an event.
   */
  async createTicketType(eventId, tierData) {
    const {
      name,
      description = null,
      priceMinor = 0,
      currency = 'NGN',
      capacity = 100,
      salesStart = null,
      salesEnd = null,
      minPerOrder = 1,
      maxPerOrder = 10,
      isActive = true,
      sortOrder = 0,
    } = tierData;

    const { data, error } = await supabase
      .from('ticket_types')
      .insert({
        event_id: eventId,
        name: name.trim(),
        description: description ? description.trim() : null,
        price_minor: Math.max(0, parseInt(priceMinor, 10) || 0),
        currency: currency.toUpperCase().slice(0, 3),
        capacity: Math.max(0, parseInt(capacity, 10) || 0),
        sales_start: salesStart || null,
        sales_end: salesEnd || null,
        min_per_order: Math.max(1, parseInt(minPerOrder, 10) || 1),
        max_per_order: Math.max(1, parseInt(maxPerOrder, 10) || 10),
        is_active: Boolean(isActive),
        sort_order: parseInt(sortOrder, 10) || 0,
      })
      .select()
      .single();

    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Update an existing ticket tier.
   */
  async updateTicketType(ticketTypeId, updates) {
    const payload = {};
    if (updates.name !== undefined) payload.name = updates.name.trim();
    if (updates.description !== undefined) payload.description = updates.description?.trim() || null;
    if (updates.priceMinor !== undefined) payload.price_minor = Math.max(0, parseInt(updates.priceMinor, 10) || 0);
    if (updates.currency !== undefined) payload.currency = updates.currency.toUpperCase().slice(0, 3);
    if (updates.capacity !== undefined) payload.capacity = Math.max(0, parseInt(updates.capacity, 10) || 0);
    if (updates.salesStart !== undefined) payload.sales_start = updates.salesStart || null;
    if (updates.salesEnd !== undefined) payload.sales_end = updates.salesEnd || null;
    if (updates.minPerOrder !== undefined) payload.min_per_order = Math.max(1, parseInt(updates.minPerOrder, 10) || 1);
    if (updates.maxPerOrder !== undefined) payload.max_per_order = Math.max(1, parseInt(updates.maxPerOrder, 10) || 10);
    if (updates.isActive !== undefined) payload.is_active = Boolean(updates.isActive);
    if (updates.sortOrder !== undefined) payload.sort_order = parseInt(updates.sortOrder, 10) || 0;
    payload.updated_at = new Date().toISOString();

    const { data, error } = await supabase
      .from('ticket_types')
      .update(payload)
      .eq('id', ticketTypeId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Soft-delete a ticket tier.
   */
  async deleteTicketType(ticketTypeId) {
    const { error } = await supabase
      .from('ticket_types')
      .update({ deleted_at: new Date().toISOString(), is_active: false })
      .eq('id', ticketTypeId);

    if (error) throw new Error(error.message);
    return true;
  },

  /**
   * Create an order with atomic ticket reservations and pass generation.
   */
  async createOrder({
    eventId,
    customerName,
    customerEmail,
    customerPhone = null,
    items = [],
    answers = [],
    attendees = [],
  }) {
    const { data, error } = await supabase.rpc('create_ticket_order', {
      p_event_id: eventId,
      p_customer_name: customerName.trim(),
      p_customer_email: customerEmail.trim().toLowerCase(),
      p_customer_phone: customerPhone ? customerPhone.trim() : null,
      p_items: items,
      p_answers: answers,
      p_attendees: attendees,
    });

    if (error) throw new Error(error.message);
    if (!data.success) throw new Error(data.message || data.error);
    return data;
  },

  /**
   * Transfer an issued ticket to a new attendee atomically.
   */
  async transferTicket({
    ticketNumber,
    currentUserEmail,
    newEmail,
    newFirstName,
    newLastName,
    newPhone = null,
  }) {
    const { data, error } = await supabase.rpc('transfer_ticket', {
      p_ticket_number: ticketNumber.trim(),
      p_current_user_email: currentUserEmail.trim().toLowerCase(),
      p_new_email: newEmail.trim().toLowerCase(),
      p_new_first_name: newFirstName.trim(),
      p_new_last_name: newLastName.trim(),
      p_new_phone: newPhone ? newPhone.trim() : null,
    });

    if (error) throw new Error(error.message);
    if (!data.success) throw new Error(data.message || data.error);
    return data;
  },

  /**
   * Get all tickets and event passes for an attendee wallet by email.
   */
  async getAttendeeWallet(email) {
    const { data, error } = await supabase.rpc('get_attendee_wallet', {
      p_email: email.trim().toLowerCase(),
    });

    if (error) throw new Error(error.message);
    return data || [];
  },

  /**
   * List orders for an event (organizer-facing).
   */
  async listOrders(eventId, orgId, { page = 1, pageSize = 20 } = {}) {
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    const { data, error, count } = await supabase
      .from('orders')
      .select(`
        *,
        order_items(*)
      `, { count: 'exact' })
      .eq('event_id', eventId)
      .eq('organization_id', orgId)
      .order('created_at', { ascending: false })
      .range(from, to);

    if (error) throw new Error(error.message);
    return { orders: data || [], total: count || 0, page, pageSize };
  },
};
