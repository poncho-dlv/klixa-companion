// Capture du micro : regroupe le son par paquets de 100 ms avant de le passer à la page.
const PACKET = 1600;

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet = new Float32Array(PACKET);
    this.filled = 0;
  }

  process(inputs) {
    this.collect(inputs[0]?.[0] || new Float32Array(0));
    // Toujours vrai : le nœud reste en vie tant que la capture tourne.
    return true;
  }

  collect(channel) {
    let offset = 0;
    while (offset < channel.length) {
      const count = Math.min(channel.length - offset, PACKET - this.filled);
      this.packet.set(channel.subarray(offset, offset + count), this.filled);
      this.filled += count;
      offset += count;
      if (this.filled === PACKET) {
        this.port.postMessage(this.packet.buffer, [this.packet.buffer]);
        this.packet = new Float32Array(PACKET);
        this.filled = 0;
      }
    }
  }
}

registerProcessor('capture', CaptureProcessor);
