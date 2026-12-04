// Throwaway prototype data. Everything here is fake.
// `code` in backticks is rendered left-to-right and never translated.
window.FAKE = {
  he: {
    name: 'עברית', prompt: 'הפוך את קוד ההפעלה לחד-פעמי ותן לו לפוג אחרי דקה', dir: 'rtl', placeholder: 'שאלה על הסשן…',
    reply1: ['Claude עדכן את `server/server.mjs` כך שכל חלון מקבל קוד הפעלה חד-פעמי.', 'לפני השינוי הקוד נשאר בתוקף כל עוד השרת רץ. עכשיו הוא פג אחרי דקה אחת, או אחרי השימוש הראשון.'],
    reply2: ['הבדיקות עברו: 14 מתוך 14. נשאר להחליט איפה לשמור את ה-cookie.'],
    code: "const code = randomBytes(16).toString('hex')\ncodes.set(code, Date.now() + 60_000)",
    askTitle: 'איפה לשמור את הסשן של הדפדפן?', askHeader: 'אחסון',
    options: [['Per-port cookie', 'שרתים מקבילים לא דורסים זה את זה.'], ['localStorage', 'פשוט יותר, אבל נגיש לסקריפטים בדף.']],
    q1: 'למה הקוד חייב להיות חד-פעמי?',
    a1: ['כי הוא מופיע ב-URL, ולכן עלול להישאר בהיסטוריה של הדפדפן. אחרי ההחלפה ב-`/?code=…` הוא כבר חסר ערך.'],
    q2: 'יש עוד מקום בריפו שמשתמש בטוקן הישן?',
    a2: ['כן. `server/ui.html` עדיין שולח את הכותרת `x-he-token`, ו-`test/server.test.mjs` בודק אותה.'],
    q3: 'מה הסיכון אם שני סשנים רצים במקביל?',
    q4: 'איפה ה-mod קורא את הסוד של השרת?',
    partial: ['ה-mod קורא את הסוד מה-stdout ב-`hooks/register.ts`. עוד בודק אם יש קוראים נוספים…'],
    simple: 'מוסבר בפשטות',
  },
  es: {
    name: 'Español', prompt: 'haz que el código de arranque sea de un solo uso y caduque al cabo de un minuto', dir: 'ltr', placeholder: 'Pregunta sobre la sesión…',
    reply1: ['Claude actualizó `server/server.mjs` para que cada ventana reciba un código de arranque de un solo uso.', 'Antes, el código era válido mientras el servidor siguiera activo. Ahora caduca al cabo de un minuto o tras el primer uso.'],
    reply2: ['Las pruebas pasan: 14 de 14. Falta decidir dónde guardar la cookie.'],
    code: "const code = randomBytes(16).toString('hex')\ncodes.set(code, Date.now() + 60_000)",
    askTitle: '¿Dónde guardamos la sesión del navegador?', askHeader: 'Almacenamiento',
    options: [['Per-port cookie', 'Los servidores simultáneos no se pisan entre sí.'], ['localStorage', 'Más simple, pero accesible a los scripts de la página.']],
    q1: '¿Por qué el código tiene que ser de un solo uso?',
    a1: ['Porque aparece en la URL y puede quedarse en el historial del navegador. Tras canjearlo en `/?code=…` ya no sirve.'],
    q2: '¿Hay otro sitio del repositorio que use el token antiguo?',
    a2: ['Sí. `server/ui.html` todavía envía la cabecera `x-he-token`, y `test/server.test.mjs` la comprueba.'],
    q3: '¿Qué riesgo hay si dos sesiones corren a la vez?',
    q4: '¿Dónde lee el mod el secreto del servidor?',
    partial: ['El mod lee el secreto de stdout en `hooks/register.ts`. Sigo buscando otros lectores…'],
    simple: 'Explicado de forma sencilla',
  },
}
// Prompts, tool steps, fallbacks and untranslated turns stay English in every language.
window.EN = {
  reply1: ['Claude updated `server/server.mjs` so that every window gets a single-use launch code.', 'Before, the code stayed valid as long as the server was running. Now it expires after one minute, or after its first use.'],
  reply2: ['Tests pass: 14 of 14. What is left is deciding where to keep the cookie.'],
  askTitle: 'Where should the browser session be kept?',
  options: [['Per-port cookie', 'Concurrent servers don’t overwrite each other.'], ['localStorage', 'Simpler, but readable by scripts on the page.']],
  earlier: [['add a test for the shutdown path', 'I added a test that closes stdin and asserts the server exits within 2s.'], ['why is CI red on Windows?', 'The path separator in `test/parent.mjs` was hard-coded.']],
  prompt: 'make the launch code single-use and expire it after a minute',
  tools1: ['Read server/server.mjs', 'Edit server/server.mjs (+18 −4)'],
  tools2: ['Bash node --test test/server.test.mjs → 14 passed'],
  fallback: 'The `Host` check stays. POSTs also need a matching `Origin`:\n```\nif (req.headers.origin !== self) return deny(res)\n```',
}
