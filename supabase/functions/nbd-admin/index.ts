
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-admin-password",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }

  if (req.method !== "POST") {
    return reply({ error: "Method not allowed" }, 405);
  }

  const expected = Deno.env.get("NBD_ADMIN_PASSWORD");

  if (!expected || req.headers.get("x-admin-password") !== expected) {
    return reply({ error: "Incorrect admin password." }, 401);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!url || !key) {
    return reply({ error: "Admin service is not configured." }, 500);
  }

  const db = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  try {
    const body = await req.json();

    if (body.action === "list") {
      const { data, error } = await db
        .from("nbd_entries")
        .select("id,wallet_address,tx_hash,username,tg_username,status,usd_value,buy_amount_eth,verification_note,submitted_at,verified_at")
        .order("submitted_at", { ascending: false })
        .limit(300);

      if (error) throw error;

      return reply({ entries: data ?? [] });
    }

    if (body.action === "review") {
      const id = String(body.entry_id ?? "");
      const status = body.status;
      const note = String(body.note ?? "").trim().slice(0, 500);

      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        return reply({ error: "Invalid entry ID." }, 400);
      }

      if (status !== "approved" && status !== "rejected") {
        return reply({ error: "Invalid review decision." }, 400);
      }

      if (!note) {
        return reply({ error: "A review note is required." }, 400);
      }

      const { data: current, error: readError } = await db
        .from("nbd_entries")
        .select("id,status")
        .eq("id", id)
        .maybeSingle();

      if (readError) throw readError;
      if (!current) return reply({ error: "Entry not found." }, 404);

      if (current.status !== "pending") {
        return reply({ error: "This entry has already been reviewed." }, 409);
      }

      const { data, error } = await db
        .from("nbd_entries")
        .update({
          status,
          verification_note: note,
          verified_at: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("status", "pending")
        .select("id,status,verification_note,verified_at")
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        return reply({ error: "Entry changed. Refresh and try again." }, 409);
      }

      return reply({ success: true, entry: data });
    }

    return reply({ error: "Unknown admin action." }, 400);

  } catch (error) {
    console.error("NBD admin error:", error);
    return reply({ error: "Could not complete request. Please try again." }, 500);
  }
});
