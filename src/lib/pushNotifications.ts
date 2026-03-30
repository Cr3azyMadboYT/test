import { PushNotifications } from '@capacitor/push-notifications'
import { LocalNotifications } from '@capacitor/local-notifications'
import { Capacitor } from '@capacitor/core'
import { supabase } from './supabase'

function makeNotificationId() {
  return Math.floor(Math.random() * 2147483647)
}

export async function setupPushNotifications(
  onNavigate: (route: string) => void
) {
  if (Capacitor.getPlatform() !== 'android') {
    console.log('Not android, skip push setup')
    return
  }

  let pushPerms = await PushNotifications.checkPermissions()

  if (pushPerms.receive === 'prompt') {
    pushPerms = await PushNotifications.requestPermissions()
  }

  if (pushPerms.receive !== 'granted') {
    console.warn('Push permission not granted')
    return
  }

  await LocalNotifications.requestPermissions()

  await PushNotifications.createChannel({
    id: 'offers',
    name: 'Oferte',
    description: 'Notificări pentru oferte noi',
    importance: 5,
    visibility: 1,
    sound: 'default',
  })

  await LocalNotifications.createChannel({
    id: 'offers',
    name: 'Oferte',
    description: 'Notificări pentru oferte noi',
    importance: 5,
    visibility: 1,
    sound: 'default',
  })

  await PushNotifications.removeAllListeners()
  await LocalNotifications.removeAllListeners()

  await PushNotifications.addListener('registration', async (token) => {
    console.log('Push token:', token.value)

    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      console.warn('No user, token not saved')
      return
    }

    const { error } = await supabase
      .from('device_push_tokens')
      .upsert(
        {
          user_id: user.id,
          token: token.value,
          platform: 'android',
          is_active: true,
        },
        { onConflict: 'token' }
      )

    console.log('save token error:', error)
    console.log('registered token:', token.value)
  })

  await PushNotifications.addListener('registrationError', (error) => {
    console.error('Registration error:', error)
  })

  await PushNotifications.addListener(
    'pushNotificationReceived',
    async (notification) => {
      console.log('pushNotificationReceived:', notification)

      try {
        await LocalNotifications.schedule({
          notifications: [
            {
              id: makeNotificationId(),
              title: notification.title || 'CeFaci',
              body: notification.body || '',
              channelId: 'offers',
              extra: notification.data || {},
            },
          ],
        })
      } catch (error) {
        console.error('Local notification schedule failed:', error)
      }
    }
  )

  await PushNotifications.addListener(
    'pushNotificationActionPerformed',
    (notification) => {
      console.log('Push action performed:', notification)
      const route = notification.notification.data?.route
      if (route) onNavigate(route)
    }
  )

  await LocalNotifications.addListener(
    'localNotificationActionPerformed',
    (notification) => {
      console.log('Local notification action performed:', notification)
      const route = notification.notification.extra?.route
      if (route) onNavigate(route)
    }
  )

  await PushNotifications.register()
}