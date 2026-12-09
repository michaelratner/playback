import { createPlaybackPdfCanvas } from "./pdf-download.js";
import { drawShareCard } from "./share-card.js";

// Highlights links contain display text and rankings. Every page uses only those shared fields.
export async function renderStoryPdf(slides, format, addPage) {
  const width = 540, height = 720, margin = 40, inner = width - 2 * margin;
  const replay = format === "replay";
  const accents = ["#d2ff55", "#cba7ff", "#ffaaa1", "#abffcf"];
  const tones = [
    ["#802d11", "#ee7632", "#8c184d"], ["#56134e", "#cb417b", "#422462"],
    ["#103f4e", "#078f92", "#233b6a"], ["#4c2668", "#9569cb", "#9a285b"]
  ];
  const font = 'system-ui, -apple-system, "Helvetica Neue", sans-serif';
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null;

  function background(ctx, index) {
    const t = tones[index % 4];
    if (replay) {
      const wash = ctx.createLinearGradient(0, height, width, 0);
      wash.addColorStop(0, t[0]);
      wash.addColorStop(.59, t[1]);
      wash.addColorStop(1, t[2]);
      ctx.fillStyle = wash;
      ctx.fillRect(0, 0, width, height);
      ctx.save();
      ctx.translate(width, 0);
      ctx.rotate(-.36);
      for (let n = 0; n < 5; n++) {
        ctx.fillStyle = n % 2 ? "#ffe2ae44" : "#ffffff16";
        ctx.fillRect(n * 54 - 180, -height, 30 + n * 3, 2 * height);
      }
      ctx.restore();
      const shade = ctx.createLinearGradient(0, 0, width, height);
      shade.addColorStop(0, "#2312266b");
      shade.addColorStop(.62, "#23122672");
      shade.addColorStop(1, "#23122611");
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, width, height);
    } else {
      ctx.fillStyle = "#17151b";
      ctx.fillRect(0, 0, width, height);
      for (const bottom of [false, true]) {
        ctx.save();
        ctx.translate(bottom ? width * .78 : width * .27, bottom ? height + 85 : -96);
        ctx.rotate((bottom ? -.22 : .19) + (index % 4 - 1) * .055);
        ctx.scale(357, 192);
        const ribbon = ctx.createRadialGradient(-.11, -.11, .17, 0, 0, 1);
        for (const [at, color] of [[0, "#17151b00"], [.58, "#17151b00"], [.64, "#7451ae"],
          [.69, "#b9ccfb"], [.72, "#a9ffb0"], [.76, "#829ccc"], [.8, "#6665be"],
          [.84, "#c9fc9d"], [.89, "#efa2b8"], [.92, "#71475f"], [.96, "#17151b00"]]) {
          ribbon.addColorStop(at, color);
        }
        ctx.fillStyle = ribbon;
        ctx.fillRect(-1, -1, 2, 2);
        ctx.restore();
      }
    }
  }

  function drawSlide(ctx, [label, value, detail, meta], index) {
    background(ctx, index);
    const accent = replay ? "#fff8ef" : accents[index % accents.length];
    const ranked = Boolean(meta?.titles?.length);
    const centered = !replay && !ranked;
    const family = (weight, size) => weight + " " + size + "px " + font;
    function block(value, weight, size, maxWidth, color) {
      ctx.font = family(weight, size);
      const lines = [];
      let line = "";
      for (const word of String(value || "").trim().split(/\s+/u).filter(Boolean)) {
        const next = line ? line + " " + word : word;
        if (ctx.measureText(next).width <= maxWidth) {
          line = next;
          continue;
        }
        if (line) lines.push(line);
        line = word;
        if (ctx.measureText(word).width <= maxWidth) continue;
        line = "";
        const chars = segmenter ? Array.from(segmenter.segment(word), part => part.segment) : Array.from(word);
        for (const char of chars) {
          if (line && ctx.measureText(line + char).width > maxWidth) {
            lines.push(line);
            line = "";
          }
          line += char;
        }
      }
      if (line) lines.push(line);
      const leading = size * 1.17;
      return {lines, height: leading * lines.length, leading, font: ctx.font, color};
    }
    function layout(scale) {
      const chunks = [];
      let total = 0;
      function append(text, weight, size, ink, gap) {
        const b = block(text, weight, size * scale, inner, ink);
        if (!b.lines.length) return;
        if (total) total += gap * scale;
        chunks.push({b, x: centered ? width / 2 : margin, y: total, align: centered ? "center" : "left"});
        total += b.height;
      }
      append(label, 700, 19, accent, 0);
      append(value, 850, ranked ? 52 : 70, accent, 15);
      append(detail, 540, ranked ? 20 : 24, "#fffcfa", 16);
      const rules = [];
      let artwork;
      if (ranked) {
        if (!replay) {
          artwork = {y: total + 14 * scale, scale, count: meta.titles.length};
          total += 105 * scale;
        }
        total += 21 * scale;
        meta.titles.forEach(([name, time], n) => {
          rules.push(total);
          total += 8 * scale;
          const rank = block(String(n + 1), 760, 19 * scale, 32, accent);
          const title = block(name, 720, 20 * scale, inner * .64 - 25, "#fffaf2");
          const duration = block(time, 550, 16 * scale, inner * .36 - 10, "#f6eefe");
          chunks.push({b: rank, x: margin, y: total, align: "left"},
            {b: title, x: margin + 25, y: total, align: "left"},
            {b: duration, x: width - margin, y: total, align: "right"});
          total += Math.max(rank.height, title.height, duration.height) + 8 * scale;
        });
      }
      return {chunks, artwork, rules, total};
    }
    const maxHeight = height - 136;
    let content = layout(1);
    for (let size = 1; content.total > maxHeight; ) {
      size *= .89;
      content = layout(size);
    }
    const offset = (height - content.total) / 2;
    // Highlights links omit posters. Match the reel's illustrated fallback cards locally.
    if (content.artwork) {
      const {y, scale, count} = content.artwork;
      for (let i = 0; i < count; i++) {
        ctx.save();
        ctx.translate(width / 2 + (i - (count - 1) / 2) * 46 * scale, offset + y + 38 * scale);
        ctx.scale(scale, scale);
        ctx.rotate([-.16, .12, -.07, .15, -.11][i]);
        ctx.fillStyle = "#211b28";
        ctx.fillRect(-29, -41, 58, 82);
        ctx.beginPath();
        ctx.rect(-27, -39, 54, 78);
        ctx.clip();
        ctx.strokeStyle = ["#c9ff74", "#958bff", "#ff9ba5", "#92f5ff", "#d8b5ff"][i];
        ctx.lineWidth = 6;
        for (let radius = 8; radius <= 135; radius += 13) {
          ctx.beginPath();
          ctx.ellipse(35, 43, radius, radius * .86, -.25, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    ctx.textBaseline = "top";
    ctx.fillStyle = "#ffffff4d";
    content.rules.forEach(y => ctx.fillRect(margin, offset + y, inner, 1));
    for (const {b, x, y, align} of content.chunks) {
      ctx.fillStyle = b.color;
      ctx.font = b.font;
      ctx.textAlign = align;
      b.lines.forEach((line, i) => ctx.fillText(line, x, offset + y + i * b.leading));
    }
    // The same segmented progress indicator as the on-screen reel.
    const segment = inner / slides.length;
    for (let n = 0; n < slides.length; n++) {
      ctx.fillStyle = n <= index ? accent : "#ffffff4d";
      ctx.fillRect(margin + n * segment, height - 28, segment - 2, 2.5);
    }
  }

  for (const [index, slide] of slides.entries()) {
    const canvas = createPlaybackPdfCanvas(width * 2, height * 2);
    try {
      if (slide[3]?.kind === "share") {
        drawShareCard(canvas, slide[3].card);
      } else {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("This browser could not draw the highlights PDF.");
        ctx.scale(2, 2);
        drawSlide(ctx, slide, index);
      }
      addPage(canvas, width, height);
    } finally {
      canvas.width = canvas.height = 1;
    }
    if (index + 1 < slides.length) await new Promise(resolve => setTimeout(resolve, 0));
  }
}
