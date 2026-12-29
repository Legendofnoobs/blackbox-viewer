import type { Language } from './types';

/**
 * Draws a crisp, retina-sharp vector language icon inside a square `(x, y, size)`.
 * Zero external image/SVG assets required — scales cleanly at 2x/3x/4x zoom.
 */
export function drawLanguageIcon(
  ctx: CanvasRenderingContext2D,
  language: Language,
  x: number,
  y: number,
  size: number
): void {
  const cx = x + size / 2;
  const cy = y + size / 2;

  ctx.save();

  switch (language) {
    case 'typeScript': {
      roundedSquare(ctx, x, y, size, 4, '#3178c6');
      ctx.fillStyle = '#ffffff';
      ctx.font = `800 ${Math.round(size * 0.48)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText('TS', x + size - 2.2, y + size - 1.8);
      break;
    }

    case 'javaScript': {
      roundedSquare(ctx, x, y, size, 4, '#f7df1e');
      ctx.fillStyle = '#18181b';
      ctx.font = `800 ${Math.round(size * 0.48)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText('JS', x + size - 2.2, y + size - 1.8);
      break;
    }

    case 'tsx':
    case 'jsx': {
      const color = language === 'tsx' ? '#61dafb' : '#facc15';
      roundedSquare(ctx, x, y, size, 5, '#191c22', '#2c313c');
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.15;
      const rx = size * 0.36;
      const ry = size * 0.14;
      for (const angle of [0, Math.PI / 3, -Math.PI / 3]) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.09, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'python': {
      roundedSquare(ctx, x, y, size, 5, '#171921', '#2c303d');
      // Blue upper snake lobe
      ctx.fillStyle = '#3b82f6';
      ctx.beginPath();
      ctx.roundRect(cx - size * 0.28, cy - size * 0.3, size * 0.34, size * 0.32, 3);
      ctx.fill();
      ctx.fillStyle = '#e5e7eb';
      ctx.beginPath();
      ctx.arc(cx - size * 0.16, cy - size * 0.2, 1.0, 0, Math.PI * 2);
      ctx.fill();

      // Yellow lower snake lobe
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.roundRect(cx - size * 0.06, cy - size * 0.02, size * 0.34, size * 0.32, 3);
      ctx.fill();
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.arc(cx + size * 0.16, cy + size * 0.2, 1.0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'rust': {
      roundedSquare(ctx, x, y, size, 5, '#1c1816', '#3a2a21');
      // Gear ring
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 1.6;
      const rOuter = size * 0.33;
      const teeth = 8;
      ctx.beginPath();
      for (let i = 0; i < teeth * 2; i++) {
        const a = (i * Math.PI) / teeth;
        const r = i % 2 === 0 ? rOuter : rOuter * 0.78;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();

      ctx.fillStyle = '#fdba74';
      ctx.font = `800 ${Math.round(size * 0.36)}px ui-serif, Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('R', cx, cy + 0.5);
      break;
    }

    case 'sql': {
      roundedSquare(ctx, x, y, size, 5, '#1b1724', '#33284a');
      ctx.strokeStyle = '#c084fc';
      ctx.fillStyle = 'rgba(192, 132, 252, 0.22)';
      ctx.lineWidth = 1.1;
      const w = size * 0.52;
      const h = size * 0.18;
      ctx.beginPath();
      ctx.ellipse(cx, cy - size * 0.2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - w / 2, cy - size * 0.2);
      ctx.lineTo(cx - w / 2, cy + size * 0.2);
      ctx.moveTo(cx + w / 2, cy - size * 0.2);
      ctx.lineTo(cx + w / 2, cy + size * 0.2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, cy + size * 0.2, w / 2, h / 2, 0, 0, Math.PI);
      ctx.stroke();
      break;
    }

    case 'go': {
      roundedSquare(ctx, x, y, size, 4, '#0891b2');
      ctx.fillStyle = '#ffffff';
      ctx.font = `800 ${Math.round(size * 0.44)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('GO', cx, cy + 0.5);
      break;
    }

    case 'json':
    case 'yaml':
    case 'toml': {
      roundedSquare(ctx, x, y, size, 5, '#1b1b22', '#2d2d38');
      ctx.fillStyle = '#a1a1aa';
      ctx.font = `700 ${Math.round(size * 0.5)}px ui-monospace, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('{}', cx, cy + 0.5);
      break;
    }

    case 'markdown': {
      roundedSquare(ctx, x, y, size, 5, '#181a24', '#2c3142');
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x + 5, y + 7);
      ctx.lineTo(x + size - 5, y + 7);
      ctx.moveTo(x + 5, y + 11.5);
      ctx.lineTo(x + size - 7, y + 11.5);
      ctx.moveTo(x + 5, y + 16);
      ctx.lineTo(x + size - 9, y + 16);
      ctx.stroke();
      break;
    }

    default: {
      roundedSquare(ctx, x, y, size, 5, '#1b1b22', '#2d2d38');
      ctx.strokeStyle = '#71717a';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(cx - 4, cy - 3);
      ctx.lineTo(cx - 7, cy);
      ctx.lineTo(cx - 4, cy + 3);
      ctx.moveTo(cx + 4, cy - 3);
      ctx.lineTo(cx + 7, cy);
      ctx.lineTo(cx + 4, cy + 3);
      ctx.stroke();
      break;
    }
  }

  ctx.restore();
}

function roundedSquare(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  r: number,
  fill: string,
  stroke?: string
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + size - r, y);
  ctx.quadraticCurveTo(x + size, y, x + size, y + r);
  ctx.lineTo(x + size, y + size - r);
  ctx.quadraticCurveTo(x + size, y + size, x + size - r, y + size);
  ctx.lineTo(x + r, y + size);
  ctx.quadraticCurveTo(x, y + size, x, y + size - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}
