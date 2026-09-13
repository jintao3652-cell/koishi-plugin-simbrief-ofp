import { Context, Schema, h } from 'koishi';
import { promises as fs } from 'node:fs';
import {} from '@shangxueink/koishi-plugin-puppeteer-without-canvas';
import path from 'node:path';

export const name = 'simbrief-ofp';
export const inject = ['puppeteer', 'canvas'];

export interface Config {
  debug: boolean;
}

export const schema = Schema.object({
  debug: Schema.boolean().default(false),
});

interface AtisInfo {
  issued?: string;
  letter?: string;
  message?: string;
}

interface SimBriefResponse {
  fetch: {
    userid: string;
    status: string;
  };
  params: {
    units: 'kgs' | 'lbs';
    airac: string;
    time_generated?: string;
  };
  general: {
    release?: string;
    icao_airline?: string;
    flight_number?: string;
    costindex?: string;
    cruise_profile?: string;
    initial_altitude?: string;
    avg_wind_dir?: string;
    avg_wind_spd?: string;
    route_distance?: string;
    route?: string;
    total_burn?: string;
    stepclimb_string?: string;
    passengers?: string;
    sid_ident?: string;
    star_ident?: string;
  };
  origin: {
    icao_code?: string;
    iata_code?: string;
    name?: string;
    plan_rwy?: string;
    elevation?: string;
    metar?: string;
    metar_time?: string;
    taf?: string;
    taf_time?: string;
    atis?: AtisInfo[];
  };
  destination: {
    icao_code?: string;
    iata_code?: string;
    name?: string;
    plan_rwy?: string;
    elevation?: string;
    metar?: string;
    metar_time?: string;
    taf?: string;
    taf_time?: string;
    atis?: AtisInfo[];
  };
  alternate?: Array<{
    icao_code?: string;
    iata_code?: string;
    name?: string;
    plan_rwy?: string;
    elevation?: string;
    metar?: string;
    metar_time?: string;
    taf?: string;
    taf_time?: string;
    atis?: AtisInfo[];
  }>;
  times?: {
    sched_out?: string;
    sched_on?: string;
    sched_block?: string;
    est_time_enroute?: string;
    orig_timezone?: string;
    dest_timezone?: string;
  };
  aircraft?: {
    name?: string;
    icao_code?: string;
    reg?: string;
  };
  weights?: {
    pax_count?: string;
    cargo?: string;
    est_zfw?: string;
    max_zfw?: string;
    est_tow?: string;
    max_tow?: string;
    est_ldw?: string;
    max_ldw?: string;
  };
  fuel?: {
    enroute_burn?: string;
    alternate_burn?: string;
    reserve?: string;
    plan_takeoff?: string;
  };
  images?: {
    directory?: string;
    map?: Array<{ name?: string; link?: string }>;
  };
  fms_downloads?: {
    directory?: string;
    [key: string]: { name?: string; link?: string } | string | undefined;
  };
  prefile?: {
    vatsim?: {
      link?: string;
    };
  };
}

async function fetchSimbrief(url: string): Promise<SimBriefResponse> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
  return response.json();
}

type UserData = Record<string, { username?: string; userid?: string }>;

type RouteImageResult = {
  segment: ReturnType<typeof h.image>;
  fileName: string;
};

export function apply(ctx: Context, config: Config) {
  const dataPath = path.resolve(ctx.baseDir, 'data', 'simbrief-ofp.json');
  const imageDir = path.resolve(ctx.baseDir, 'data', 'simbrief-ofp-images');
  const cleanupIntervalMs = 5 * 60 * 1000;
  const autoRecallMs = 100 * 1000;
  let writeQueue = Promise.resolve();

  const cleanupRouteImages = async () => {
    try {
      const files = await fs.readdir(imageDir);
      const targets = files.filter((name) => /^route-\d+\.png$/i.test(name));
      if (!targets.length) return;
      await Promise.allSettled(
        targets.map((name) => fs.unlink(path.resolve(imageDir, name))),
      );
    } catch (err: any) {
      if (err?.code !== 'ENOENT') {
        ctx.logger.warn(`清理 OFP 截图失败: ${err.message}`);
      }
    }
  };

  const cleanupTimer = setInterval(() => {
    cleanupRouteImages().catch((err: any) => {
      ctx.logger.warn(`清理 OFP 截图失败: ${err.message}`);
    });
  }, cleanupIntervalMs);
  cleanupTimer.unref?.();
  ctx.on('dispose', () => clearInterval(cleanupTimer));

  const readUserData = async (): Promise<UserData> => {
    try {
      const raw = await fs.readFile(dataPath, 'utf8');
      const data = JSON.parse(raw) as UserData;
      return data && typeof data === 'object' ? data : {};
    } catch (err: any) {
      if (err?.code === 'ENOENT') return {};
      ctx.logger.warn(`读取数据失败: ${err.message}`);
      return {};
    }
  };

  const writeUserData = async (data: UserData) => {
    await fs.mkdir(path.dirname(dataPath), { recursive: true });
    const content = JSON.stringify(data, null, 2);
    await fs.writeFile(dataPath, content, 'utf8');
  };

  const updateUserData = async (userId: string, patch: Partial<UserData[string]>) => {
    writeQueue = writeQueue.then(async () => {
      const data = await readUserData();
      const current = data[userId] ?? {};
      data[userId] = { ...current, ...patch };
      await writeUserData(data);
    });
    await writeQueue;
  };

  const captureRouteImage = async (url: string): Promise<RouteImageResult | null> => {
    if (!url || url === '无') return null;
    const fileName = `route-${Date.now()}.png`;
    const filePath = path.resolve(imageDir, fileName);

    try {
      await fs.mkdir(imageDir, { recursive: true });
      const page = await ctx.puppeteer.page();
      try {
        await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 2 });
        await page.goto(url, { waitUntil: 'networkidle2', timeout: 20000 });
        await page.evaluate(async () => {
          await document.fonts?.ready;
          await Promise.all(Array.from(document.images).map(async (image) => {
            if (image.complete) return;
            await Promise.race([
              new Promise<void>(resolve => {
                image.addEventListener('load', () => resolve(), { once: true });
                image.addEventListener('error', () => resolve(), { once: true });
              }),
              new Promise<void>(resolve => setTimeout(resolve, 10000)),
            ]);
          }));
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        });
        const buffer = await page.screenshot({ type: 'png', fullPage: true });
        await fs.writeFile(filePath, buffer);
        return { segment: h.image(buffer, 'image/png'), fileName };
      } finally {
        await page.close();
      }
    } catch (err: any) {
      ctx.logger.warn(`航路图片截图失败: ${err.message}`);
      return null;
    }
  };

  const onerror = (message: string) => {
    if (config.debug) ctx.logger.warn(message);
  };

  const scheduleRecall = (session: any, messageIds: string[]) => {
    if (!session?.bot || !session?.channelId || messageIds.length === 0) return;
    const timer = setTimeout(() => {
      Promise.allSettled(
        messageIds.map((messageId) => session.bot.deleteMessage(session.channelId, messageId)),
      ).catch((err: any) => onerror(`自动撤回失败: ${err.message}`));
    }, autoRecallMs);
    timer.unref?.();
  };

  const sendWithRecall = async (session: any, content: any) => {
    const sent = await session.send(content);
    const messageIds = Array.isArray(sent) ? sent.filter(Boolean) : (sent ? [sent] : []);
    scheduleRecall(session, messageIds as string[]);
  };

  ctx
    .command('SIMB绑定 <username:text>', '绑定 SimBrief 用户名')
    .action(async ({ session }, username) => {
      if (!session?.userId) {
        return '当前上下文无法识别用户。';
      }
      const trimmed = username?.trim() ?? '';
      const looksLikeUsername = /^[a-zA-Z0-9._-]+$/.test(trimmed);
      if (!trimmed || !looksLikeUsername) {
        await sendWithRecall(session, '请输入有效的 SimBrief 用户名（仅字母/数字/点/下划线/短横线）。');
        return;
      }
      await updateUserData(session.userId, { username: trimmed });
      await sendWithRecall(session, `已绑定用户名：${trimmed}`);
    });

  ctx
    .command('SIMB绑定ID <userid:text>', '绑定 SimBrief Pilot ID')
    .action(async ({ session }, userid) => {
      if (!session?.userId) {
        return '当前上下文无法识别用户。';
      }
      if (!userid?.trim()) {
        await sendWithRecall(session, '请输入要绑定的 SimBrief Pilot ID。');
        return;
      }
      await updateUserData(session.userId, { userid: userid.trim() });
      await sendWithRecall(session, `已绑定 Pilot ID：${userid.trim()}`);
    });

  ctx
    .command('simb查询 [value:text]', '查询 SimBrief 最新飞行计划')
    .option('id', '-i 使用 Pilot ID')
    .action(async ({ session, options = {} as { id?: boolean } }, value) => {
      if (!session?.userId) {
        return '当前上下文无法识别用户。';
      }
      ctx.logger.info(`用户 ${session.userId} 触发 SIMB 查询`);

      let username = '';
      let userid = '';
      const mentionedId = session.elements
        ?.find((el) => el.type === 'at' && (el.attrs?.id || el.attrs?.qq))
        ?.attrs?.id ?? session.elements
          ?.find((el) => el.type === 'at' && (el.attrs?.id || el.attrs?.qq))
          ?.attrs?.qq;
      const targetUserId = mentionedId || session.userId;

      if (value) {
        const trimmed = value.trim();
        if (options.id || /^[0-9]+$/.test(trimmed)) {
          userid = trimmed;
        } else if (!mentionedId) {
          const looksLikeUsername = /^[a-zA-Z0-9._-]+$/.test(trimmed);
          if (looksLikeUsername) {
            username = trimmed;
          }
        }
      }

      if (!username && !userid) {
        const data = await readUserData();
        const user = data[targetUserId];
        if (user) {
          username = user.username ?? '';
          userid = user.userid ?? '';
        }
      }

      if (!username && !userid && mentionedId && mentionedId !== session.userId) {
        await sendWithRecall(session, '对方尚未绑定 SimBrief 用户名或 Pilot ID。\n请使用：\n simb {Alias (Username)}    \n 或是\n simb {Pilot ID}\n或先绑定：\n  simb绑定 {Alias (Username)}  如：simb绑定 SDGAID\n \n  simb绑定ID 822822 \n 绑定后直接 simb查询即可。');
        return;
      }

      if (!username && !userid) {
        await sendWithRecall(session, '未绑定 SimBrief 用户名或 Pilot ID。\n请使用：\n simb {Alias (Username)}    \n 或是 \n simb {Pilot ID}\n或先绑定：\n  simb绑定 {Alias (Username)}  如：simb绑定 SDGAID\n  \n simb绑定ID {Pilot ID}  如：simb绑定ID 822822 \n 绑定后直接 simb查询即可。');
        return;
      }

      const queryParam = username
        ? `username=${encodeURIComponent(username)}`
        : `userid=${encodeURIComponent(userid)}`;

      const url = `https://www.simbrief.com/api/xml.fetcher.php?${queryParam}&json=v2`;

      try {
        const data = await fetchSimbrief(url);

        if (data.fetch?.status !== 'Success' || !data.general) {
          await sendWithRecall(session, '未获取到有效的飞行计划（用户可能尚未生成最新计划）。');
          return;
        }

        const g = data.general;
        const o = data.origin ?? {};
        const dest = data.destination ?? {};
        const alt = data.alternate?.[0];
        const w = data.weights ?? {};
        const f = data.fuel ?? {};
        const t = data.times ?? {};
        const ac = data.aircraft ?? {};

        const units = data.params?.units === 'kgs' ? 'kg' : 'lbs';
        const formatNumber = (v?: string) => {
          if (!v) return 'N/A';
          const n = Number(v);
          if (Number.isNaN(n)) return v;
          return n.toLocaleString('en-US');
        };
        const u = (v?: string) => (v ? `${formatNumber(v)} ${units}` : 'N/A');
        const toNumber = (v?: string) => {
          if (!v) return NaN;
          const n = Number(v);
          return Number.isNaN(n) ? NaN : n;
        };

        const pad2 = (n: number) => String(n).padStart(2, '0');
        const parseOffsetMinutes = (offset?: string) => {
          if (!offset) return 0;
          const m = offset.match(/([+-])(\d{2}):(\d{2})/);
          if (!m) return 0;
          const sign = m[1] === '-' ? -1 : 1;
          return sign * (Number(m[2]) * 60 + Number(m[3]));
        };
        const formatLocalTime = (iso?: string, offset?: string) => {
          if (!iso) return 'N/A';
          const d = new Date(iso);
          if (Number.isNaN(d.getTime())) return 'N/A';
          const minutes = parseOffsetMinutes(offset);
          const local = new Date(d.getTime() + minutes * 60 * 1000);
          return `${pad2(local.getUTCHours())}:${pad2(local.getUTCMinutes())}`;
        };
        const formatUtcTime = (iso?: string) => {
          if (!iso) return 'N/A';
          const d = new Date(iso);
          if (Number.isNaN(d.getTime())) return 'N/A';
          return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
        };
        const formatZTime = (iso?: string) => {
          if (!iso) return '无';
          const d = new Date(iso);
          if (Number.isNaN(d.getTime())) return '无';
          return `${pad2(d.getUTCDate())}${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}Z`;
        };
        const formatDate = (iso?: string) => {
          if (!iso) return 'N/A';
          const d = new Date(iso);
          if (Number.isNaN(d.getTime())) return 'N/A';
          return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
        };
        const formatDuration = (hms?: string) => {
          if (!hms) return 'N/A';
          const parts = hms.split(':').map((p) => Number(p));
          if (parts.length < 2 || parts.some((p) => Number.isNaN(p))) return hms;
          const hours = parts[0];
          const minutes = parts[1];
          return `${pad2(hours)}:${pad2(minutes)} (${hours}小时${minutes}分)`;
        };
        const buildAtis = (atis?: AtisInfo[]) => {
          if (!atis || atis.length === 0) return 'ATIS：（无）';
          const first = atis[0];
          const time = formatZTime(first.issued);
          if (!first.message) return `ATIS (${time})：${first.letter ?? '无'}`;
          const lines = first.message
            .replace(/\r/g, '')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
          let letter = first.letter ?? '';
          const details: string[] = [];
          for (const line of lines) {
            if (line.startsWith('ATIS')) {
              const m = line.match(/ATIS\s+\w+\s+([A-Z])\s+\d{6}/i);
              if (m) letter = m[1].toUpperCase();
              continue;
            }
            let cleaned = line.replace(/^\+?\[([^\]]+)\]\s*/, '$1 ');
            cleaned = cleaned.replace(/\s+/g, ' ').trim();
            if (cleaned) details.push(cleaned);
          }
          const summary = details.join(', ');
          const header = letter ? `${letter} - ` : '';
          return `ATIS (${time})：${header}${summary || '无'}`;
        };

        const flightNo = `${g.icao_airline || ''}${g.flight_number || ''}`.trim() || 'N/A';
        const date = formatDate(t.sched_out);
        const aircraftName = ac.name ? `${ac.name}${ac.icao_code ? ` (${ac.icao_code})` : ''}` : (ac.icao_code || 'N/A');
        const reg = ac.reg || 'N/A';
        const depName = `${o.name ?? 'N/A'} (${o.icao_code ?? 'N/A'}${o.iata_code ? ` / ${o.iata_code}` : ''})`;
        const arrName = `${dest.name ?? 'N/A'} (${dest.icao_code ?? 'N/A'}${dest.iata_code ? ` / ${dest.iata_code}` : ''})`;
        const altName = alt
          ? `${alt.name ?? 'N/A'} (${alt.icao_code ?? 'N/A'}${alt.iata_code ? ` / ${alt.iata_code}` : ''})`
          : '无';

        const depTimeUtc = formatUtcTime(t.sched_out);
        const depTimeLocal = formatLocalTime(t.sched_out, t.orig_timezone);
        const arrTimeUtc = formatUtcTime(t.sched_on);
        const arrTimeLocal = formatLocalTime(t.sched_on, t.dest_timezone);
        const blockTime = formatDuration(t.sched_block);

        const cruiseAltFt = g.initial_altitude ? Number(g.initial_altitude) : NaN;
        const cruiseAlt = Number.isNaN(cruiseAltFt)
          ? 'N/A'
          : `FL${Math.round(cruiseAltFt / 100)} (${formatNumber(String(cruiseAltFt))} ft)`;

        const pax = w.pax_count ?? g.passengers ?? 'N/A';
        const cargo = w.cargo ? `${formatNumber(w.cargo)} ${units}` : 'N/A';

        const routeMap = data.images?.map?.find((m) => (m.name || '').toLowerCase().includes('route'))
          ?? data.images?.map?.[0];
        const routeMapUrl = routeMap?.link && data.images?.directory
          ? `${data.images.directory}${routeMap.link}`
          : '无';

        const routeImage = await captureRouteImage(routeMapUrl);

        const pdfEntry = typeof data.fms_downloads?.pdf === 'object' ? data.fms_downloads.pdf : undefined;
        const pdfUrl = data.fms_downloads?.directory && pdfEntry?.link
          ? `${data.fms_downloads.directory}${pdfEntry.link}`
          : '无';
        const buildFmsLines = () => {
          const result: string[] = ['══════ FMS 航路文件下载 ═════='];
          const fms = data.fms_downloads;
          const directory = (fms?.directory as string | undefined) ?? '';
          if (!fms || !directory) {
            result.push('无');
            return result;
          }
          const entries = Object.entries(fms)
            .filter(([key, value]) => key !== 'directory' && value && typeof value === 'object')
            .map(([key, value]) => {
              const v = value as { name?: string; link?: string };
              return { key, name: v.name || key, link: v.link || '' };
            })
            .filter((item) => item.link);
          entries.sort((a, b) => a.name.localeCompare(b.name));
          for (const item of entries) {
            result.push(`${item.name}\n${directory}${item.link}`);
            result.push('');
          }
          if (result[result.length - 1] === '') result.pop();
          return result;
        };

        const vatsimLink = data.prefile?.vatsim?.link || '无';

        const headerLines = [
          '══════ 用户信息 ═════=',
          `用户ID：${data.fetch?.userid || 'N/A'}`,
          `用户当前AIRAC: ${data.params?.airac || 'N/A'}`,
          '',
          '══════ 航班基本概况 ═════=',
          `航班号  ${flightNo}`,
          `日期  ${date}`,
          `机型  ${aircraftName}`,
          `注册号  ${reg}`,
          `起飞机场  ${depName}  (${o.elevation ? `机场高度 ${formatNumber(o.elevation)} ft` : 'N/A'})`,
          `计划起飞跑道  ${o.plan_rwy || 'N/A'}`,
          `目的地机场  ${arrName}  (${dest.elevation ? `机场高度 ${formatNumber(dest.elevation)} ft` : 'N/A'})`,
          `计划落地跑道  ${dest.plan_rwy || 'N/A'}`,
          `备降机场  ${altName}  (${alt?.elevation ? `机场高度 ${formatNumber(alt.elevation)} ft` : 'N/A'})`,
          `计划起飞时间  ${depTimeUtc} (${depTimeLocal} 当地时间)`,
          `计划落地时间  ${arrTimeUtc} (${arrTimeLocal} 当地时间)`,
          `预计航程时间  ${blockTime}`,
          '',
          '══════ 航路信息 ═════=',
          `航路  ${g.route || 'N/A'}`,
          `航路距离  ${g.route_distance || 'N/A'} 海里`,
          `SID  ${g.sid_ident || 'N/A'}`,
          `STAR  ${g.star_ident || 'N/A'}`,
          `S/C（STEP CLIMB）  ${g.stepclimb_string || 'N/A'}`,
          '',
          '══════ 航图图片 ═════=',
        ];

        const tailLines = [
          '',
          'VATSIM计划提交以及FMS航路下载请查看下方聊天记录。',
          '',
          `以上信息基于 SimBrief 生成的 OFP ${g.release ?? '2'} (${formatDate(data.params?.time_generated)} ${formatUtcTime(data.params?.time_generated).replace(' UTC', 'Z')}).`,
          '建议起飞前再次核对最新气象和 NOTAM。祝您飞行愉快！',
        ];

        const vatsimLines = [
          '══════ VATSIM 计划提交链接 ═════=',
          '点击下方链接可直接预载飞行计划到 VATSIM：',
          vatsimLink,
        ];

        const fmsLines = buildFmsLines();
        const fuelAndPdfLines = [
          '══════ 燃油与载重信息 ═════=',
          `旅客人数  ${pax}`,
          `货物重量  ${cargo}`,
          `预计零油重量 (ZFW)  ${u(w.est_zfw)}`,
          `最大零油重量 (MZFW)  ${u(w.max_zfw)}`,
          `预计起飞重量 (TOW)  ${u(w.est_tow)}`,
          `预计落地重量 (LDW)  ${u(w.est_ldw)}`,
          `巡航高度  ${cruiseAlt}`,
          `成本指数（CI）  ${g.costindex || 'N/A'}`,
          `航程耗油  ${u(f.enroute_burn)}`,
          `储备耗油  ${(() => {
            const altBurn = toNumber(f.alternate_burn);
            const reserve = toNumber(f.reserve);
            if (Number.isNaN(altBurn) || Number.isNaN(reserve)) return 'N/A';
            return `${formatNumber(String(altBurn + reserve))} ${units}`;
          })()}`,
          `总起飞油量  ${u(f.plan_takeoff)}`,
          '',
          '',
          '══════ PDF 飞行计划下载 ═════=',
          pdfUrl,
          '',
        ];

        const botName = session.bot?.user?.name || session.selfId;
        const detailForward = h('message', { forward: true }, [
          h('message', '燃油与载重及PDF下载'),
          h('message', { userId: session.selfId, nickname: botName }, fuelAndPdfLines.join('\n')),
        ]);
        const forward = h('message', { forward: true }, [
          h('message','VATSIM提交及计划下载'),
          h('message', { userId: session.selfId, nickname: botName }, vatsimLines.join('\n')),
          h('message', { userId: session.selfId, nickname: botName }, fmsLines.join('\n')),
        ]);

        if (routeImage) {
          const headText = headerLines.join('\n');
          const tailText = tailLines.join('\n');
          await sendWithRecall(session, [
            h('message', [headText, '\n', routeImage.segment, '\n', tailText]),
            detailForward,
            forward,
          ]);
          return;
        }

        const fallbackLines = [...headerLines, `航线图\n${routeMapUrl}`, ...tailLines];
        await sendWithRecall(session, [fallbackLines.join('\n'), detailForward, forward]);
        return;
      } catch (err: any) {
        onerror(`查询失败: ${err.message}`);

        if (err.message.includes('timeout')) {
          await sendWithRecall(session, 'SimBrief 响应超时，请稍后再试。');
          return;
        }
        if (err.message.includes('429')) {
          await sendWithRecall(session, '请求过于频繁，请等待几分钟后再试。');
          return;
        }
        if (err.message.includes('404') || err.message.includes('not found')) {
          await sendWithRecall(session, '未找到飞行计划，请确认用户名/ID 正确且已生成计划。');
          return;
        }

        await sendWithRecall(session, '查询失败');
      }
    });
}
