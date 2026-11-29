import { CanvasTexture, Sprite, SpriteMaterial, SRGBColorSpace } from 'three';
import type { RoomPlace } from './storage.js';

const NAME_FONT = '600 50px system-ui, sans-serif';
const COMPACT_NAME_FONT = '600 40px system-ui, sans-serif';
const DESTINATION_FONT = '700 24px system-ui, sans-serif';
const DESTINATION_LABEL = 'DESTINATION';
const TEXT_X = 116;
const MAX_TEXT_WIDTH = 744;
const PIXELS_PER_METER = 880;

function nameLines(context: CanvasRenderingContext2D, name: string): string[] {
  const lines: string[] = [];
  let remaining = name;
  while (context.measureText(remaining).width > MAX_TEXT_WIDTH) {
    let end = 0;
    for (const character of remaining) {
      const next = end + character.length;
      if (end > 0 && context.measureText(remaining.slice(0, next)).width > MAX_TEXT_WIDTH) break;
      end = next;
    }
    const wordBreak = remaining.lastIndexOf(' ', end);
    if (wordBreak > 0) end = wordBreak;
    lines.push(remaining.slice(0, end));
    remaining = remaining.slice(end).trimStart();
  }
  return [...lines, remaining];
}

function drawPin(context: CanvasRenderingContext2D, x: number, y: number, accent: string, selected: boolean): void {
  context.save();
  context.translate(x, y);
  context.beginPath();
  context.arc(0, 0, 34, 0, 2 * Math.PI);
  context.fillStyle = selected ? accent : '#173e3a';
  context.fill();

  context.beginPath();
  context.moveTo(0, 18);
  context.bezierCurveTo(-7, 11, -15, 3, -15, -5);
  context.arc(0, -5, 15, Math.PI, 0);
  context.bezierCurveTo(15, 3, 7, 11, 0, 18);
  context.closePath();
  context.moveTo(5, -5);
  context.arc(0, -5, 5, 0, 2 * Math.PI);
  context.fillStyle = selected ? '#092332' : accent;
  context.fill('evenodd');
  context.restore();
}

export function createPlaceMarker(place: RoomPlace, selected: boolean): Sprite | null {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return null;

  context.font = NAME_FONT;
  const compact = context.measureText(place.name).width > 2 * MAX_TEXT_WIDTH;
  const nameFont = compact ? COMPACT_NAME_FONT : NAME_FONT;
  const lineHeight = compact ? 45 : 55;
  context.font = nameFont;
  const lines = nameLines(context, place.name);
  const nameWidth = Math.max(...lines.map(line => context.measureText(line).width));
  context.font = DESTINATION_FONT;
  const statusWidth = selected ? context.measureText(DESTINATION_LABEL).width : 0;
  canvas.width = TEXT_X + Math.ceil(Math.min(MAX_TEXT_WIDTH, Math.max(120, nameWidth, statusWidth))) + 36;

  const cardTop = 14;
  const textHeight = lines.length * lineHeight + (selected ? 33 : 0);
  const cardHeight = Math.max(96, textHeight + 26);
  const cardBottom = cardTop + cardHeight;
  const anchorY = cardBottom + 49;
  canvas.height = anchorY + 29;
  const centerX = canvas.width / 2;
  const accent = selected ? '#91ebff' : '#84f6cb';

  context.beginPath();
  context.moveTo(centerX, cardBottom - 1);
  context.lineTo(centerX, anchorY);
  context.strokeStyle = accent;
  context.lineWidth = selected ? 5 : 4;
  context.stroke();

  context.beginPath();
  context.arc(centerX, anchorY, selected ? 20 : 16, 0, 2 * Math.PI);
  context.fillStyle = '#092332';
  context.fill();
  context.lineWidth = 3;
  context.stroke();
  context.beginPath();
  context.arc(centerX, anchorY, selected ? 8 : 6, 0, 2 * Math.PI);
  context.fillStyle = accent;
  context.fill();

  const background = context.createLinearGradient(0, cardTop, canvas.width, cardBottom);
  background.addColorStop(0, selected ? '#173d53' : '#143331');
  background.addColorStop(1, '#0a1725');
  context.beginPath();
  context.roundRect(14, cardTop, canvas.width - 28, cardHeight, 34);
  context.fillStyle = background;
  context.fill();
  context.strokeStyle = selected ? accent : '#4c9d87';
  context.lineWidth = selected ? 4 : 2;
  context.stroke();
  drawPin(context, 64, cardTop + cardHeight / 2, accent, selected);

  let textY = cardTop + (cardHeight - textHeight) / 2;
  context.textBaseline = 'middle';
  if (selected) {
    context.font = DESTINATION_FONT;
    context.fillStyle = accent;
    context.fillText(DESTINATION_LABEL, TEXT_X, textY + 16);
    textY += 33;
  }
  context.font = nameFont;
  context.fillStyle = '#f1faff';
  for (const line of lines) {
    context.fillText(line, TEXT_X, textY + lineHeight / 2, MAX_TEXT_WIDTH);
    textY += lineHeight;
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const marker = new Sprite(new SpriteMaterial({ map: texture, depthWrite: false, toneMapped: false }));
  marker.name = place.id;
  marker.position.set(place.x, place.y, place.z);
  marker.center.set(0.5, 1 - anchorY / canvas.height);
  marker.scale.set(canvas.width / PIXELS_PER_METER, canvas.height / PIXELS_PER_METER, 1);
  marker.raycast = (raycaster, intersections) => {
    const next = intersections.length;
    Sprite.prototype.raycast.call(marker, raycaster, intersections);
    const uv = intersections[next]?.uv;
    if (!uv) return;

    // Ignore transparent margins so a label behind this sprite can still be hit.
    const x = Math.abs(uv.x * canvas.width - centerX);
    const y = (1 - uv.y) * canvas.height;
    const onCard = y >= cardTop && y <= cardBottom && x <= centerX - 14;
    const pinRadius = selected ? 22 : 18;
    const onPin = Math.hypot(x, y - anchorY) <= pinRadius;
    if (!onCard && !onPin) intersections.pop();
  };
  return marker;
}
