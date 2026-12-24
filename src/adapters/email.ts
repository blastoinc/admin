import { connect, type Socket } from "node:net";
import { connect as secureConnect } from "node:tls";
import { flag } from "../rules.ts";

export interface Mailer {
  send(mail: {from: string; to: string; subject: string; text: string}): Promise<void>;
}
const base64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
export function smtp(env: Record<string, string | undefined>,
  dial = (host: string, port: number, secure: boolean): Socket =>
    secure ? secureConnect({host, port, servername: host}) : connect(port, host)): Mailer {
  const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASS: pass } = env;
  const secure = env.SMTP_SECURE !== "false";
  const port = Number(env.SMTP_PORT || (secure ? 465 : 25));
  if (!host || !flag("request.smtp", true, !!user, !!pass, secure, Number.isInteger(port) ? port : 0))
    throw Error("Invalid SMTP configuration");
  return {
    async send({from,to,subject,text}) {
      if (![from,to].every(x => /^[^\s<>@\x00-\x1f]+@[^\s<>@\x00-\x1f]+$/.test(x)))
        throw Error("Invalid envelope");
      const socket = dial(host, port, secure);
      const commands: [number[], string][] = [
        [[220], "EHLO localhost"],
      ];
      if (user) commands.push([[250], "AUTH PLAIN " + base64("\0" + user + "\0" + pass)]);
      commands.push(
        [[user ? 235 : 250], "MAIL FROM:<" + from + ">"],
        [[250], "RCPT TO:<" + to + ">"],
        [[250,251], "DATA"],
        [[354], ["From: " + from, "To: " + to, "Subject: =?UTF-8?B?" + base64(subject) + "?=",
          "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8",
          "Content-Transfer-Encoding: base64", "", base64(text).match(/.{1,76}/g)?.join("\r\n") || "", "."].join("\r\n")],
        [[250], "QUIT"],
      );
      try {
        await new Promise<void>((resolve,reject) => {
          const fail = () => reject(Error("SMTP delivery failed"));
          socket.setTimeout(15000, fail);
          socket.on("error", fail).on("close", fail);
          let buffer = "";
          socket.on("data", chunk => {
            buffer += new TextDecoder().decode(chunk);
            if (buffer.length > 65536) return fail();
            while (buffer.includes("\r\n")) {
              const line = buffer.slice(0, buffer.indexOf("\r\n"));
              buffer = buffer.slice(line.length + 2);
              if (/^\d{3}-/.test(line)) continue;
              const step = commands.shift();
              if (!step || !step[0].includes(Number(line.slice(0,3)))) return fail();
              socket.write(step[1] + "\r\n");
              if (!commands.length) return resolve();
            }
          });
        });
      } finally { socket.destroy(); }
    },
  };
}
