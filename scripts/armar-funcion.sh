#!/bin/sh
# Junta una función con los archivos compartidos en un solo archivo,
# para pegarlo en el editor de funciones del panel de Supabase.
# Uso: sh scripts/armar-funcion.sh agente
set -e
F="$1"; D="supabase/functions"; OUT="para-pegar/$F.ts"
mkdir -p para-pegar
{
  echo "// ARCHIVO GENERADO: no lo edites aquí. Edita supabase/functions/ y vuelve a armarlo."
  grep -h '^import .* from "jsr:\|^import .* from "npm:' "$D/$F/index.ts" || true
  for f in db uso precios correo archivos agenda cargar conversacion calendario agente claude procesar mensajeria alertas transcripcion personal cambios pdf resumen guia admin recordatorios anticipos rescate consumo; do
    echo; echo "// ----- _shared/$f.ts -----"
    perl -0pe 's/^import[^;]*?from "\.\/[^"]*";\n//mg' "$D/_shared/$f.ts"
  done
  echo; echo "// ----- $F/index.ts -----"
  grep -v '^import ' "$D/$F/index.ts"
} > "$OUT"
echo "$OUT"
