# Plataforma de cobros · PayPal + Firebase + Cloudflare Workers

Enlaces de pago (fijos y variables), widgets para webs externas, panel de administración y webhooks verificados.
Todo corre en **un solo Worker de Cloudflare**: sirve `public/` (frontend) y atiende `/api/*` (`src/`). Sin dependencias npm de ejecución.

## Seguridad (resumen)
- El importe nunca se toma del navegador: `create-order` lo resuelve contra el enlace/widget guardado y valida rango y moneda.
- Un pago pasa a `completed` solo con una captura verificada (importe, moneda y `custom_id`) o un webhook con firma verificada por PayPal.
- Idempotencia: `PayPal-Request-Id`, bloqueo atómico con ETag en Firebase y webhooks deduplicados por id de evento.
- Firebase: las reglas niegan todo acceso desde el navegador; solo el Worker escribe, con la cuenta de servicio.
- El panel exige token de Firebase Auth (verificado con Google) y `uid == ADMIN_UID`.
- Tarjetas: PayPal Card Fields; los datos de tarjeta nunca pasan por este sistema.

## Paso 1 · Firebase
1. Authentication → activa *Correo/contraseña* y crea tu usuario (su UID es `ADMIN_UID`).
2. Realtime Database → Reglas → pega `firebase.rules.json` → Publicar.
3. Configuración del proyecto → Tus apps → Web: datos ya puestos en `public/js/firebase-config.js`.
4. Cuentas de servicio → *Generar nueva clave privada* (JSON). Conviértela a base64 (será el secreto `FIREBASE_SERVICE_ACCOUNT_BASE64`, cabe en un secreto de Cloudflare):
   - Linux/Mac: `base64 -w0 serviceAccount.json`
   - PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("serviceAccount.json"))`
   **No subas ese JSON a Git.**

## Paso 2 · PayPal
1. developer.paypal.com → Apps & Credentials → **Sandbox** → tu app: Client ID (ya en `wrangler.jsonc`) y Secret.
2. Tarjetas Visa/Mastercard: requieren que PayPal apruebe *Advanced Credit and Debit Card Payments* para tu cuenta (puede no estar disponible en República Dominicana). Si no está habilitado, el formulario de tarjeta no aparece y funciona PayPal Checkout.
3. El webhook se crea después de publicar (Paso 3.5).

## Paso 3 · Publicar desde GitHub (recomendado)

Este proyecto es un **Cloudflare Worker con recursos estáticos**, no una web estática independiente. GitHub almacena el código y GitHub Actions ejecuta Wrangler para publicar el Worker.

1. Crea un repositorio en GitHub llamado `payment-platform` (recomendado: **Private**).
2. Sube el contenido de esta carpeta a la raíz del repositorio. La carpeta `.github/workflows/deploy.yml` debe quedar incluida.
3. En Cloudflare → My Profile → API Tokens, crea un token con permisos para editar Workers (y acceso a la cuenta donde se desplegará).
4. En GitHub, abre el repositorio → Settings → Secrets and variables → Actions → New repository secret. Crea estos dos secretos:
   - `CLOUDFLARE_API_TOKEN`: el token creado en Cloudflare.
   - `CLOUDFLARE_ACCOUNT_ID`: el Account ID de tu cuenta de Cloudflare.
5. En GitHub → Actions, habilita los workflows si GitHub lo solicita.
6. Haz un `push` a la rama `main` (o ejecuta manualmente **Deploy Cloudflare Worker** desde Actions). El workflow instalará Wrangler y ejecutará `npx wrangler deploy`.
7. En Cloudflare → Workers & Pages, confirma que se creó/actualizó `payment-platform`.

### Configurar secretos de la aplicación en Cloudflare

En el Worker `payment-platform` → Settings → Variables and secrets, añade como **Secrets**:
- `PAYPAL_CLIENT_SECRET`
- `FIREBASE_SERVICE_ACCOUNT_BASE64`
- `PAYPAL_WEBHOOK_ID` (cuando hayas creado el webhook de PayPal)

No pongas estos secretos en GitHub como archivos, en el código ni en `wrangler.jsonc`. Los dos primeros se usan en tiempo de ejecución por el Worker. Si los agregas después del primer despliegue, vuelve a ejecutar el workflow para publicar los cambios.

La dirección será `https://payment-platform.TU-SUBDOMINIO.workers.dev` (o tu dominio propio en Settings → Domains & Routes). Añádela en Firebase → Authentication → Configuración → Dominios autorizados.

En PayPal → Apps & Credentials → Sandbox → Webhooks, registra `https://TU-DIRECCION/api/paypal/webhook` con los eventos `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.PENDING`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.DECLINED`, `PAYMENT.CAPTURE.REFUNDED` y `PAYMENT.CAPTURE.REVERSED`. Guarda el ID del webhook como el Secret `PAYPAL_WEBHOOK_ID` en Cloudflare.

### Alternativa: Cloudflare Workers Builds

También puedes conectar el repositorio directamente desde Cloudflare → Workers & Pages → Create → Connect to Git. Usa `npx wrangler deploy` como comando de despliegue y no necesitas el workflow de GitHub Actions. **Usa un solo método de despliegue automático** para evitar ejecuciones duplicadas.

## Uso
- **Enlace:** Panel → Enlaces de pago → crear → *Copiar enlace* (`/pay.html?l=ID`).
- **Widget:** Panel → Widgets → crear → *Código* → pegar en la web externa (`public/test-widget.html` es un ejemplo).
- Dominio autorizado del widget: se comprueba con el origen que informa el navegador (barrera práctica, no infalible). Aun así, solo se puede pagar lo configurado.

## Rutas
`POST /api/paypal/create-order` · `POST /api/paypal/capture-order` · `GET /api/paypal/payment-status` · `POST /api/paypal/webhook` · `GET /api/public/config` · `POST /api/public/cancel` · `/api/admin/items?kind=link|widget` (GET/POST/PATCH/DELETE) · `GET /api/admin/payments` · `GET /api/admin/settings`

## Límites del plan gratuito de Cloudflare (verificados en su documentación)
100.000 peticiones/día y **10 ms de CPU por petición** (la espera de red no cuenta). La firma del token de Firebase usa WebCrypto y se cachea ~1 h por instancia. Si ves el error 1102 ("Worker exceeded resource limits") en Métricas, el plan de pago de Workers (5 USD/mes) elimina ese límite.

## Pruebas recomendadas antes de pasar a Live
1. Sandbox: pago fijo y variable (rango), cancelar, completar y comprobar la transacción en el panel.
2. Reenviar un webhook desde PayPal: no debe duplicar nada.
3. Widget en una web de otro dominio, con y sin dominio autorizado.
4. `/api/admin/*` sin sesión → 401; con otro usuario → 403.
5. Producción: crea app **Live** y webhook Live en PayPal; cambia `PAYPAL_ENV` a `live` y `PAYPAL_CLIENT_ID`, y los secretos.
