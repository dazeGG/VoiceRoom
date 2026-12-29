/** Camera and screen pictures drawn on a canvas, so a frame needs no device and no file. */
export interface FakeMedia {
  camera(name: string, hue: number): MediaStream | null;
  screen(): MediaStream | null;
  stop(): void;
}

type Draw = (context: CanvasRenderingContext2D, width: number, height: number, tick: number) => void;

export function createFakeMedia(): FakeMedia {
  const timers: number[] = [];
  const streams: MediaStream[] = [];

  function stream(width: number, height: number, draw: Draw): MediaStream | null {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context || typeof canvas.captureStream !== 'function') return null;
    let tick = 0;
    const paint = () => draw(context, width, height, tick++);
    paint();
    const made = canvas.captureStream(10);
    timers.push(window.setInterval(paint, 100));
    streams.push(made);
    return made;
  }

  return {
    camera: (name, hue) =>
      stream(640, 360, (context, width, height, tick) => {
        context.fillStyle = `hsl(${hue} 35% 30%)`;
        context.fillRect(0, 0, width, height);
        const sway = Math.sin(tick / 8) * 6;
        context.fillStyle = `hsl(${hue} 45% 62%)`;
        context.beginPath();
        context.arc(width / 2 + sway, 150, 60, 0, Math.PI * 2);
        context.fill();
        context.beginPath();
        context.ellipse(width / 2 + sway, 330, 130, 100, 0, 0, Math.PI * 2);
        context.fill();
        context.fillStyle = 'white';
        context.font = '24px sans-serif';
        // My own picture is shown mirrored, so it carries no words.
        if (name) context.fillText(`камера: ${name}`, 20, 36);
      }),
    screen: () =>
      stream(1280, 720, (context, width, height, tick) => {
        context.fillStyle = 'hsl(220 30% 14%)';
        context.fillRect(0, 0, width, height);
        context.fillStyle = 'hsl(140 40% 35%)';
        context.fillRect(0, height - 160, width, 160);
        context.fillStyle = 'hsl(40 90% 60%)';
        context.fillRect((tick * 12) % width, height - 240, 60, 80);
        context.fillStyle = 'white';
        context.font = '40px sans-serif';
        context.fillText('Экран Макса: игра', 40, 70);
      }),
    stop() {
      for (const timer of timers.splice(0)) window.clearInterval(timer);
      for (const made of streams.splice(0)) for (const track of made.getTracks()) track.stop();
    }
  };
}
