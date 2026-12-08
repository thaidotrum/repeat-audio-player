const CATALOG_KEY = 'catalog.json';

function corsHeaders(env, request) {
  const allowed = env.ALLOWED_ORIGIN || '*';
  const origin = request.headers.get('Origin') || '*';
  const allowOrigin = allowed === '*' ? '*' : (origin === allowed ? origin : allowed);

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Pin, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
  };
}

function jsonResponse(data, status, env, request) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(env, request),
    },
  });
}

function slugify(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'item';
}

async function readCatalog(bucket) {
  const obj = await bucket.get(CATALOG_KEY);
  if (!obj) return [];
  try {
    const data = await obj.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

async function writeCatalog(bucket, tracks) {
  await bucket.put(CATALOG_KEY, JSON.stringify(tracks, null, 2), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
}

function isAuthorized(request, env) {
  const expectedPin = env.ADMIN_PIN;
  if (!expectedPin) {
    // Nếu chưa đặt ADMIN_PIN secret thì từ chối các thao tác ghi để đảm bảo an toàn
    return { ok: false, reason: 'Server chưa cấu hình ADMIN_PIN. Chạy: npx wrangler secret put ADMIN_PIN' };
  }
  const providedPin = request.headers.get('X-Admin-Pin') || '';
  if (providedPin !== expectedPin) {
    return { ok: false, reason: 'Sai mã PIN quản trị.' };
  }
  return { ok: true };
}

function sanitizeTranscript(raw) {
  if (!raw) return [];
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((line) => ({
      speaker: String(line?.speaker || '').trim(),
      en: String(line?.en || '').trim(),
      vi: String(line?.vi || '').trim(),
    }))
    .filter((line) => line.en || line.vi);
}

function sanitizeSegment(raw) {
  if (!raw || typeof raw !== 'object') return { ok: true, segment: null };
  const start =
    raw.start === null || raw.start === undefined || raw.start === ''
      ? null
      : Number(raw.start);
  const end =
    raw.end === null || raw.end === undefined || raw.end === ''
      ? null
      : Number(raw.end);

  if (start !== null && (!Number.isFinite(start) || start < 0)) {
    return { ok: false, error: 'Giá trị Start không hợp lệ.' };
  }
  if (end !== null && (!Number.isFinite(end) || end < 0)) {
    return { ok: false, error: 'Giá trị End không hợp lệ.' };
  }
  if (start === null && end === null) {
    return { ok: true, segment: null };
  }

  const cleanStart = start === null ? null : Math.round(start * 10) / 10;
  const cleanEnd = end === null ? null : Math.round(end * 10) / 10;

  if (cleanStart !== null && cleanEnd !== null && cleanEnd <= cleanStart) {
    return { ok: false, error: 'Điểm End phải lớn hơn điểm Start.' };
  }

  const validPair = cleanStart !== null && cleanEnd !== null && cleanEnd > cleanStart;
  return {
    ok: true,
    segment: {
      start: cleanStart,
      end: cleanEnd,
      enabled: Boolean(validPair && raw.enabled),
    },
  };
}

function parseRangeHeader(rangeHeader, totalSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null;
  const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
  let start = startStr ? parseInt(startStr, 10) : 0;
  let end = endStr ? parseInt(endStr, 10) : totalSize - 1;

  if (Number.isNaN(start) && !Number.isNaN(end)) {
    // Suffix range: bytes=-500
    start = Math.max(totalSize - end, 0);
    end = totalSize - 1;
  } else {
    if (Number.isNaN(start)) start = 0;
    if (Number.isNaN(end) || end >= totalSize) end = totalSize - 1;
  }

  if (start < 0 || start > end || start >= totalSize) return null;
  return { offset: start, length: end - start + 1, start, end };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }

    // Health check
    if (request.method === 'GET' && (pathname === '/' || pathname === '/api/health')) {
      return jsonResponse({ ok: true, service: 'toeic-repeat-audio-api' }, 200, env, request);
    }

    // POST /api/auth/login - Xác thực tài khoản Admin
    if (request.method === 'POST' && pathname === '/api/auth/login') {
      if (!env.ADMIN_PIN) {
        return jsonResponse(
          { error: 'Server chưa cấu hình ADMIN_PIN.' },
          500,
          env,
          request
        );
      }
      const body = await request.json().catch(() => ({}));
      const expectedUser = (env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (username !== expectedUser || password !== env.ADMIN_PIN) {
        return jsonResponse(
          { error: 'Sai tên đăng nhập hoặc mật khẩu Admin.' },
          401,
          env,
          request
        );
      }

      return jsonResponse(
        { ok: true, role: 'admin', username: env.ADMIN_USERNAME || 'admin' },
        200,
        env,
        request
      );
    }

    // GET /api/tracks - Lấy danh sách tất cả bài nghe
    if (request.method === 'GET' && pathname === '/api/tracks') {
      const tracks = await readCatalog(env.AUDIO_BUCKET);
      const basePublic = (env.PUBLIC_R2_URL || '').replace(/\/+$/, '');
      const origin = url.origin;

      const hydrated = tracks.map((t) => ({
        ...t,
        audioUrl: basePublic
          ? `${basePublic}/${t.r2Key}`
          : `${origin}/api/audio/${encodeURIComponent(t.r2Key)}`,
      }));

      return jsonResponse({ tracks: hydrated }, 200, env, request);
    }

    // GET /api/audio/:key - Stream audio từ R2 có hỗ trợ Range (tua mượt)
    if (request.method === 'GET' && pathname.startsWith('/api/audio/')) {
      const key = decodeURIComponent(pathname.slice('/api/audio/'.length));
      if (!key || key === CATALOG_KEY || key.includes('..')) {
        return jsonResponse({ error: 'Invalid audio key' }, 400, env, request);
      }

      const rangeHeader = request.headers.get('Range');
      if (rangeHeader) {
        const head = await env.AUDIO_BUCKET.head(key);
        if (!head) return jsonResponse({ error: 'Audio not found' }, 404, env, request);

        const range = parseRangeHeader(rangeHeader, head.size);
        if (!range) {
          return new Response(null, {
            status: 416,
            headers: {
              'Content-Range': `bytes */${head.size}`,
              ...corsHeaders(env, request),
            },
          });
        }

        const obj = await env.AUDIO_BUCKET.get(key, {
          range: { offset: range.offset, length: range.length },
        });
        if (!obj) return jsonResponse({ error: 'Audio not found' }, 404, env, request);

        const headers = new Headers(corsHeaders(env, request));
        obj.writeHttpMetadata(headers);
        headers.set('Content-Type', headers.get('Content-Type') || 'audio/mpeg');
        headers.set('Accept-Ranges', 'bytes');
        headers.set('Content-Range', `bytes ${range.start}-${range.end}/${head.size}`);
        headers.set('Content-Length', String(range.length));
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');

        return new Response(obj.body, { status: 206, headers });
      }

      const obj = await env.AUDIO_BUCKET.get(key);
      if (!obj) return jsonResponse({ error: 'Audio not found' }, 404, env, request);

      const headers = new Headers(corsHeaders(env, request));
      obj.writeHttpMetadata(headers);
      headers.set('Content-Type', headers.get('Content-Type') || 'audio/mpeg');
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Content-Length', String(obj.size));
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');

      return new Response(obj.body, { status: 200, headers });
    }

    // POST /api/upload - Upload file audio mới + metadata lên R2
    if (request.method === 'POST' && pathname === '/api/upload') {
      const auth = isAuthorized(request, env);
      if (!auth.ok) return jsonResponse({ error: auth.reason }, 401, env, request);

      const form = await request.formData();
      const file = form.get('file');
      const ets = String(form.get('ets') || '').trim();
      const test = String(form.get('test') || '').trim();
      const part = String(form.get('part') || '').trim();
      const questions = String(form.get('questions') || '').trim();
      const title = String(form.get('title') || '').trim();
      const transcript = sanitizeTranscript(form.get('transcript'));

      if (!file || typeof file === 'string') {
        return jsonResponse({ error: 'Thiếu file audio.' }, 400, env, request);
      }
      if (!ets || !test || !part || !questions) {
        return jsonResponse(
          { error: 'Vui lòng nhập đầy đủ: ETS năm nào, Test nào, Part nào, Câu nào.' },
          400,
          env,
          request
        );
      }

      // Giới hạn kích thước 50MB mỗi file
      const MAX_BYTES = 50 * 1024 * 1024;
      if (file.size > MAX_BYTES) {
        return jsonResponse({ error: 'File vượt quá giới hạn 50MB.' }, 413, env, request);
      }

      const extMatch = (file.name || '').match(/\.([a-zA-Z0-9]+)$/);
      const ext = extMatch ? extMatch[1].toLowerCase() : 'mp3';
      const id = `${slugify(ets)}-${slugify(test)}-${slugify(part)}-${slugify(questions)}-${Date.now().toString(36)}`;
      const r2Key = `audio/${slugify(ets)}/${slugify(test)}/${slugify(part)}/${id}.${ext}`;

      await env.AUDIO_BUCKET.put(r2Key, file.stream(), {
        httpMetadata: {
          contentType: file.type || 'audio/mpeg',
        },
        customMetadata: {
          ets,
          test,
          part,
          questions,
        },
      });

      const track = {
        id,
        ets,
        test,
        part,
        questions,
        title: title || `${ets} • ${test} • ${part} • Câu ${questions}`,
        r2Key,
        fileName: file.name || `${id}.${ext}`,
        size: file.size,
        transcript,
        createdAt: new Date().toISOString(),
      };

      const catalog = await readCatalog(env.AUDIO_BUCKET);
      catalog.unshift(track);
      await writeCatalog(env.AUDIO_BUCKET, catalog);

      const basePublic = (env.PUBLIC_R2_URL || '').replace(/\/+$/, '');
      const hydratedTrack = {
        ...track,
        audioUrl: basePublic
          ? `${basePublic}/${r2Key}`
          : `${url.origin}/api/audio/${encodeURIComponent(r2Key)}`,
      };

      return jsonResponse({ track: hydratedTrack }, 201, env, request);
    }

    // PUT /api/tracks/:id/transcript - Cập nhật transcript Anh - Việt
    const transcriptMatch = pathname.match(/^\/api\/tracks\/([^/]+)\/transcript$/);
    if (request.method === 'PUT' && transcriptMatch) {
      const auth = isAuthorized(request, env);
      if (!auth.ok) return jsonResponse({ error: auth.reason }, 401, env, request);

      const trackId = decodeURIComponent(transcriptMatch[1]);
      const body = await request.json().catch(() => ({}));
      const transcript = sanitizeTranscript(body.transcript);

      const catalog = await readCatalog(env.AUDIO_BUCKET);
      const index = catalog.findIndex((t) => t.id === trackId);
      if (index === -1) {
        return jsonResponse({ error: 'Không tìm thấy bài nghe.' }, 404, env, request);
      }

      catalog[index] = {
        ...catalog[index],
        transcript,
        updatedAt: new Date().toISOString(),
      };
      await writeCatalog(env.AUDIO_BUCKET, catalog);

      return jsonResponse({ track: catalog[index] }, 200, env, request);
    }

    // PUT /api/tracks/:id/segment - Lưu đoạn Start - End tùy chỉnh lên R2
    const segmentMatch = pathname.match(/^\/api\/tracks\/([^/]+)\/segment$/);
    if (request.method === 'PUT' && segmentMatch) {
      const auth = isAuthorized(request, env);
      if (!auth.ok) return jsonResponse({ error: auth.reason }, 401, env, request);

      const trackId = decodeURIComponent(segmentMatch[1]);
      const body = await request.json().catch(() => ({}));
      const parsed = sanitizeSegment(body.segment);
      if (!parsed.ok) {
        return jsonResponse({ error: parsed.error }, 400, env, request);
      }

      const catalog = await readCatalog(env.AUDIO_BUCKET);
      const index = catalog.findIndex((t) => t.id === trackId);
      if (index === -1) {
        return jsonResponse({ error: 'Không tìm thấy bài nghe.' }, 404, env, request);
      }

      const nowIso = new Date().toISOString();
      catalog[index] = {
        ...catalog[index],
        segment: parsed.segment,
        segmentUpdatedAt: nowIso,
        updatedAt: nowIso,
      };
      await writeCatalog(env.AUDIO_BUCKET, catalog);

      return jsonResponse({ track: catalog[index] }, 200, env, request);
    }

    // DELETE /api/tracks/:id - Xóa bài nghe khỏi R2 và catalog
    const deleteMatch = pathname.match(/^\/api\/tracks\/([^/]+)$/);
    if (request.method === 'DELETE' && deleteMatch) {
      const auth = isAuthorized(request, env);
      if (!auth.ok) return jsonResponse({ error: auth.reason }, 401, env, request);

      const trackId = decodeURIComponent(deleteMatch[1]);
      const catalog = await readCatalog(env.AUDIO_BUCKET);
      const index = catalog.findIndex((t) => t.id === trackId);
      if (index === -1) {
        return jsonResponse({ error: 'Không tìm thấy bài nghe.' }, 404, env, request);
      }

      const [removed] = catalog.splice(index, 1);
      if (removed.r2Key) {
        await env.AUDIO_BUCKET.delete(removed.r2Key);
      }
      await writeCatalog(env.AUDIO_BUCKET, catalog);

      return jsonResponse({ deleted: trackId }, 200, env, request);
    }

    return jsonResponse({ error: 'Not found' }, 404, env, request);
  },
};
