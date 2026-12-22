/** The site's name appears here and in index.html. */
export const SITE_NAME = 'Visualizer Deluxe';
export const AUDIO_BITRATE = 256_000;
export const videoBitrate = (fps: number): number => (fps > 30 ? 12_000_000 : 8_000_000);
/** H.264 constant quality (lower is better). The prototype used 16; 18 is within 1 dB of what 4:2:0 colour allows. */
export const QUANTIZER = 18;
