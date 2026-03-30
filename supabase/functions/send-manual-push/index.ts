/// <reference lib="deno.ns" />
/// <reference lib="dom" />

import { createClient } from 'npm:@supabase/supabase-js@2'
import { JWT } from 'npm:google-auth-library@9'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY)

const FCM_PROJECT_ID = Deno.env.get('FCM_PROJECT_ID')!
const FCM_CLIENT_EMAIL = Deno.env.get('FCM_CLIENT_EMAIL')!
const FCM_PRIVATE_KEY_B64 = Deno.env.get('FCM_PRIVATE_KEY_B64')!

const FCM_PRIVATE_KEY = new TextDecoder().decode(
  Uint8Array.from(atob(FCM_PRIVATE_KEY_B64), (c) => c.charCodeAt(0))
)

type ManualPushPayload = {
  offer_id: string
  title?: string
  body?: string
  route?: string
  promote?: boolean
  promotion_days?: number
  promotion_priority?: number
}

async function getAccessToken() {
  const jwt = new JWT({
    email: FCM_CLIENT_EMAIL,
    key: FCM_PRIVATE_KEY,
    scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
  })

  const { access_token } = await jwt.authorize()

  if (!access_token) {
    throw new Error('No access token')
  }

  return access_token
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  })
}

function getBearerToken(req: Request) {
  const authHeader = req.headers.get('Authorization') || req.headers.get('authorization')

  if (!authHeader) return null
  if (!authHeader.startsWith('Bearer ')) return null

  return authHeader.slice(7).trim()
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    if (req.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405)
    }

    const token = getBearerToken(req)

    if (!token) {
      return jsonResponse({ error: 'Missing authorization header' }, 401)
    }

    const {
      data: { user },
      error: userError,
    } = await authClient.auth.getUser(token)

    if (userError || !user) {
      return jsonResponse({ error: 'Invalid JWT' }, 401)
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()

    if (profileError || profile?.role !== 'admin') {
      return jsonResponse({ error: 'Forbidden' }, 403)
    }

    const payload: ManualPushPayload = await req.json()

    if (!payload.offer_id) {
      return jsonResponse({ error: 'offer_id is required' }, 400)
    }

    const { data: offer, error: offerError } = await supabase
      .from('offers')
      .select('*')
      .eq('id', payload.offer_id)
      .single()

    if (offerError || !offer) {
      return jsonResponse({ error: 'Offer not found' }, 404)
    }

    if (payload.promote) {
      const days = payload.promotion_days ?? 7
      const priority = payload.promotion_priority ?? 1

      const startsAt = new Date()
      const expiresAt = new Date()
      expiresAt.setDate(expiresAt.getDate() + days)

      const { error: promoError } = await supabase
        .from('offers')
        .update({
          is_promoted: true,
          promotion_starts_at: startsAt.toISOString(),
          promotion_expires_at: expiresAt.toISOString(),
          promotion_priority: priority,
          promotion_push_sent: true,
        })
        .eq('id', payload.offer_id)

      if (promoError) throw promoError
    }

    const pushTitle =
      payload.title?.trim() || '🔥 Ofertă nouă în zona ta'

    const pushBody =
      payload.body?.trim() || 'Intră acum și vezi ce a apărut pe CeFaci 👀'

    const pushRoute =
      payload.route?.trim() || `/offer/${payload.offer_id}`

    const { data: tokens, error: tokensError } = await supabase
      .from('device_push_tokens')
      .select('id, token')
      .eq('is_active', true)
      .eq('platform', 'android')

    if (tokensError) throw tokensError

    if (!tokens || tokens.length === 0) {
      await supabase.from('push_logs').insert({
        offer_id: payload.offer_id,
        title: pushTitle,
        body: pushBody,
        sent_count: 0,
      })

      return jsonResponse({ success: true, sent: 0 })
    }

    const accessToken = await getAccessToken()
    const invalidIds: string[] = []
    let sentCount = 0

    await Promise.all(
      tokens.map(async (device: { id: string; token: string }) => {
        const res = await fetch(
          `https://fcm.googleapis.com/v1/projects/${FCM_PROJECT_ID}/messages:send`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              message: {
                token: device.token,
                notification: {
                  title: pushTitle,
                  body: pushBody,
                },
                data: {
                  route: pushRoute,
                  offer_id: payload.offer_id,
                  type: payload.promote ? 'promoted_offer' : 'manual_push',
                },
                android: {
                  priority: 'high',
                  notification: {
                    channel_id: 'offers',
                    sound: 'default',
                    click_action: 'FCM_PLUGIN_ACTIVITY',
                    default_vibrate_timings: true,
                    notification_priority: 'PRIORITY_MAX',
                    visibility: 'PUBLIC',
                  },
                },
              },
            }),
          }
        )

        const responseText = await res.text()
        let json: any = null

        try {
          json = responseText ? JSON.parse(responseText) : null
        } catch {
          json = { raw: responseText }
        }

        if (res.ok) {
          sentCount += 1
          return
        }

        const err = JSON.stringify(json)

        if (err.includes('UNREGISTERED') || err.includes('INVALID_ARGUMENT')) {
          invalidIds.push(device.id)
        }

        console.error('FCM error:', json)
      })
    )

    if (invalidIds.length > 0) {
      await supabase
        .from('device_push_tokens')
        .update({ is_active: false })
        .in('id', invalidIds)
    }

    await supabase.from('push_logs').insert({
      offer_id: payload.offer_id,
      title: pushTitle,
      body: pushBody,
      sent_count: sentCount,
    })

    return jsonResponse({
      success: true,
      sent: sentCount,
    })
  } catch (e) {
    console.error('send-manual-push fatal error:', e)

    return jsonResponse(
      {
        error: e instanceof Error ? e.message : 'Unknown error',
      },
      500
    )
  }
})