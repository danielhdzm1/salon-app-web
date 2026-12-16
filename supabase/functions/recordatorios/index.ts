// =============================================================
// Función: recordatorios
// La llama la base de datos cada hora (pg_cron). Manda los recordatorios
// de las citas que empiezan pronto y revisa los anticipos pendientes.
// Necesita el secreto CRON_SECRET (el mismo que se guarda en el Vault
// de la base de datos), para que nadie más pueda llamarla.
// =============================================================
import { activarRegistroUso } from "../_shared/uso.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { enviarPlantilla, mensajeroWhatsApp } from "../_shared/mensajeria.ts";
import { mandarRecordatorios } from "../_shared/recordatorios.ts";
import { revisarAnticipos } from "../_shared/anticipos.ts";
import { calendarioDesdeSecretos } from "../_shared/calendario.ts";

Deno.serve(async (req: Request) => {
  const secreto = Deno.env.get("CRON_SECRET");
  if (!secreto || req.headers.get("x-cron-secret") !== secreto) {
    return new Response("Prohibido", { status: 403 });
  }
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    activarRegistroUso(db);
    const resultado = {
      ...(await mandarRecordatorios(db, enviarPlantilla)),
      anticipos: await revisarAnticipos(db, mensajeroWhatsApp, calendarioDesdeSecretos()),
    };
    return new Response(JSON.stringify(resultado), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500 });
  }
});
