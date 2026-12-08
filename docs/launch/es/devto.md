# dev.to (etiquetas en español)

- Reglas leídas: etiqueta #spanish https://dev.to/t/spanish ("La etiqueta oficial para post en español"; pide un español "lo más neutro posible", sin regionalismos); etiqueta #showdev https://dev.to/t/showdev (para mostrar proyectos propios, sin tono "corporativo o de ventas", no sirve para compartir tutoriales); guía del editor https://dev.to/p/editor_guide (máximo cuatro etiquetas, campo `ai_disclosure_level`, `canonical_url`); código de conducta https://dev.to/page/code-of-conduct (pide declarar la ayuda de IA y prohíbe el plagio).
- Actividad: #spanish tiene publicaciones del 7 y 8 de diciembre; #showdev también.
- Etiquetas: `spanish, showdev, opensource, claudecode` (cuatro). Comprueba en el editor que `claudecode` exista y se use; si no, cambia por `ai`.
- Declaración de IA: pon `ai_disclosure_level: some_ai` si dejas texto redactado por el agente; `no_ai` solo si lo reescribes tú por completo.
- Fecha más temprana: cuando el README.es.md esté fusionado; sin periodo de espera.
- Portada: docs/assets/sidechat-window.png (1000 x 420 es el tamaño recomendado; recórtala).

## Texto (con front matter)

```markdown
---
title: Lee tu sesión de Claude Code en español, en una ventana aparte
published: false
description: Sidechat abre una ventana lateral que traduce cada turno de Claude Code a tu idioma y te permite hacer preguntas sin ensuciar el contexto principal.
tags: spanish, showdev, opensource, claudecode
canonical_url: https://github.com/danielrispler/claude-code-sidechat
ai_disclosure_level: some_ai
---

Trabajo con Claude Code todos los días y casi todo lo que muestra está en inglés. Para leerlo con calma y hacer preguntas sobre lo que acaba de pasar, tenía que alternar entre la terminal y un traductor. Así que creé Sidechat, un plugin de código abierto para Claude Code con licencia MIT.

## Qué hace

Escribes `/sidechat` en tu sesión y se abre una ventana en el navegador, al lado de la terminal:

- Mirror traduce cada turno al idioma que elijas, cualquiera que sea, incluidos los que se escriben de derecha a izquierda, como el árabe.
- Ask te permite hacer preguntas sobre la sesión. Ni la pregunta ni la respuesta entran en el contexto de la sesión principal.
- Investigate responde a una pregunta después de revisar los archivos del repositorio, en modo de solo lectura.
- Cada sesión de Claude Code tiene su propia pestaña en la misma ventana.

## Qué motor usa y qué datos envía

En macOS 26 o superior, la traducción rápida usa el traductor de Apple en tu equipo, sin enviar nada fuera. Si no, puedes usar Claude (con tu propio inicio de sesión) o una API compatible con OpenAI con tu clave; las preguntas también pueden ir a una herramienta de línea de comandos que ya uses. Los motores que no selecciones no reciben ningún dato. El servidor local solo escucha en `127.0.0.1`.

Como lee tu sesión, el README tiene una sección propia, "What Sidechat runs, sends and stores", con lo que ejecuta, lo que envía y a quién, y lo que guarda en disco.

## Probarlo

```
/plugin install sidechat --marketplace danielrispler/claude-code-sidechat
```

Después, ejecuta `/sidechat` en Claude Code y elige tu idioma en el menú **Language**.

- README en español: https://github.com/danielrispler/claude-code-sidechat/blob/main/README.es.md
- Código: https://github.com/danielrispler/claude-code-sidechat

Si algo no te funciona, puedes abrir un issue en español.
```
