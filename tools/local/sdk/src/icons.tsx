export interface IconGlyph { viewBox: string; body: string }
export function Icon({ glyph, size }: { glyph: IconGlyph; size: number; decorative?: boolean }) {
  return <svg width={size} height={size} viewBox={glyph.viewBox} aria-hidden="true" dangerouslySetInnerHTML={{ __html: glyph.body }} />;
}
