import React, { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useBooking } from '@/contexts/BookingContext';
import { useToast } from '@/hooks/use-toast';
import { Clock, Loader2, Mail, Save, Settings } from 'lucide-react';
import { api } from '@/lib/api';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const DURATION_OPTIONS = [
  { value: 10, label: '10 minutes' },
  { value: 15, label: '15 minutes' },
  { value: 20, label: '20 minutes' },
  { value: 30, label: '30 minutes' },
  { value: 45, label: '45 minutes' },
  { value: 60, label: '1 hour' },
];

export const WorkingHoursSetup: React.FC = () => {
  const { settings, updateSettings, saveSettings, saveWorkingHours, saving } = useBooking();
  const { toast } = useToast();
  const [dirty, setDirty] = useState(false);
  const [emailReady, setEmailReady] = useState<boolean | null>(null);
  const [notificationQueue, setNotificationQueue] = useState<{ pending: number; retrying: number }>({ pending: 0, retrying: 0 });
  const [testingEmail, setTestingEmail] = useState(false);

  useEffect(() => {
    let active = true;
    api.getEmailDeliveryStatus().then((status) => { if (active) setEmailReady(status.emailConfigured); }).catch(() => { if (active) setEmailReady(false); });
    if (settings.businessId) api.getBusinessNotificationStatus(settings.businessId).then((status) => { if (active) setNotificationQueue(status); }).catch(() => undefined);
    return () => { active = false; };
  }, [settings.businessId]);

  const hasInvalidHours = settings.workingHours.some(
    (workingHour) => workingHour.enabled && workingHour.startTime >= workingHour.endTime,
  );

  const updateSettingDraft = (newSettings: Partial<typeof settings>) => {
    updateSettings(newSettings);
    setDirty(true);
  };

  const updateWorkingHour = (
    dayIndex: number,
    field: keyof (typeof settings.workingHours)[0],
    value: boolean | string,
  ) => {
    const newWorkingHours = [...settings.workingHours];
    newWorkingHours[dayIndex] = { ...newWorkingHours[dayIndex], [field]: value };
    updateSettingDraft({ workingHours: newWorkingHours });
  };

  const toggleAllDays = (enabled: boolean) => {
    updateSettingDraft({
      workingHours: settings.workingHours.map((workingHour) => ({ ...workingHour, enabled })),
    });
  };

  const setAllSameHours = () => {
    const mondayHours = settings.workingHours[1];
    updateSettingDraft({
      workingHours: settings.workingHours.map((workingHour) => ({
        ...workingHour,
        startTime: mondayHours.startTime,
        endTime: mondayHours.endTime,
      })),
    });
  };

  const saveChanges = async () => {
    if (hasInvalidHours) {
      return;
    }

    try {
      await saveSettings();
      await saveWorkingHours(settings.workingHours);
      setDirty(false);
      toast({
        title: 'Settings saved',
        description: 'Artemis Booking settings and working hours were updated.',
      });
    } catch (error) {
      toast({
        title: 'Save failed',
        description:
          error instanceof Error ? error.message : 'Settings could not be saved. Please try again.',
        variant: 'destructive',
      });
    }
  };

  return (
    <div className="space-y-6">
      {emailReady === false ? <Alert variant="destructive"><AlertDescription>Booking emails are not configured. Set up the Artemis sender address before accepting live patient bookings.</AlertDescription></Alert> : null}
      {notificationQueue.pending > 0 ? <Alert variant={notificationQueue.retrying > 0 ? 'destructive' : 'default'}><AlertDescription>{notificationQueue.retrying > 0 ? `${notificationQueue.retrying} appointment email${notificationQueue.retrying === 1 ? ' is' : 's are'} retrying after a delivery failure. They will retry automatically; check the email binding and sender configuration.` : `${notificationQueue.pending} appointment email${notificationQueue.pending === 1 ? ' is' : 's are'} queued for delivery.`}</AlertDescription></Alert> : null}
      {emailReady === true ? <Alert><AlertDescription>Booking email delivery is configured. Send a test message before opening the booking page to patients. The result confirms Cloudflare accepted the message; check Email Service Activity for its final delivery status.</AlertDescription><Button className="mt-3" size="sm" variant="outline" disabled={testingEmail} onClick={async () => { setTestingEmail(true); try { const result = await api.sendTestEmail(); toast({ title: 'Email accepted by Cloudflare', description: `Tracking ID: ${result.messageId || 'not returned'}. Check Email Service Activity for delivery status.` }); } catch (error) { toast({ title: 'Email test failed', description: error instanceof Error ? error.message : 'Email could not be sent.', variant: 'destructive' }); } finally { setTestingEmail(false); } }}>{testingEmail ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Send test email</Button></Alert> : null}
      {hasInvalidHours && (
        <Alert variant="destructive">
          <AlertDescription>Start time must be before end time for every open day.</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Practice profile</CardTitle>
          <p className="text-sm text-muted-foreground">These details help patients know they have found the right clinician.</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div><Label htmlFor="practitionerName">Clinician name</Label><Input id="practitionerName" value={settings.practitionerName} onChange={(event) => updateSettingDraft({ practitionerName: event.target.value })} placeholder="Dr. Jane Smith" /></div>
            <div><Label htmlFor="specialty">Specialty</Label><Input id="specialty" value={settings.specialty} onChange={(event) => updateSettingDraft({ specialty: event.target.value })} placeholder="Family medicine" /></div>
            <div><Label htmlFor="practicePhone">Practice phone</Label><Input id="practicePhone" type="tel" value={settings.practicePhone} onChange={(event) => updateSettingDraft({ practicePhone: event.target.value })} placeholder="+27 ..." /></div>
            <div><Label htmlFor="address">Street address</Label><Input id="address" value={settings.address} onChange={(event) => updateSettingDraft({ address: event.target.value })} placeholder="Practice address" /></div>
            <div><Label htmlFor="city">City or town</Label><Input id="city" value={settings.city} onChange={(event) => updateSettingDraft({ city: event.target.value })} placeholder="Johannesburg" /></div>
            <div><Label htmlFor="region">Province or region</Label><Input id="region" value={settings.region} onChange={(event) => updateSettingDraft({ region: event.target.value })} placeholder="Gauteng" /></div>
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <div><div className="flex items-center justify-between"><Label htmlFor="latitude">Latitude (Find My Doc)</Label><Button type="button" size="sm" variant="ghost" onClick={() => { if (!navigator.geolocation) return; navigator.geolocation.getCurrentPosition((position) => updateSettingDraft({ latitude: position.coords.latitude, longitude: position.coords.longitude })); }}>Use device location</Button></div><Input id="latitude" type="number" step="any" value={settings.latitude ?? ''} onChange={(event) => updateSettingDraft({ latitude: event.target.value ? Number(event.target.value) : null })} placeholder="-26.2041" /></div>
            <div><Label htmlFor="longitude">Longitude (Find My Doc)</Label><Input id="longitude" type="number" step="any" value={settings.longitude ?? ''} onChange={(event) => updateSettingDraft({ longitude: event.target.value ? Number(event.target.value) : null })} placeholder="28.0473" /></div>
            <div><Label htmlFor="accentColor">Practice accent color</Label><Input id="accentColor" type="color" value={settings.accentColor} onChange={(event) => updateSettingDraft({ accentColor: event.target.value })} className="h-10 p-1" /></div>
          </div>
          <div><Label htmlFor="privacyNotice">Practice privacy details</Label><Textarea id="privacyNotice" value={settings.privacyNotice} onChange={(event) => updateSettingDraft({ privacyNotice: event.target.value })} maxLength={5000} placeholder="Explain how your practice uses booking details, how long it keeps them, and how patients can contact you with privacy questions." /><p className="mt-1 text-xs text-muted-foreground">This appears in your patient-facing privacy information. Add your practice-specific details before accepting bookings.</p></div>
          <label className="flex items-center gap-3 rounded-lg border p-4">
            <Switch checked={settings.listed} onCheckedChange={(listed) => updateSettingDraft({ listed })} />
            <span><span className="block font-medium">Show in Find My Doc</span><span className="text-sm text-muted-foreground">List this practice in public nearby search.</span></span>
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle className="flex items-center gap-2">
            <Settings className="h-5 w-5 text-muted-foreground" />
            Business Settings
          </CardTitle>
          <Button onClick={() => void saveChanges()} disabled={!dirty || saving || hasInvalidHours}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Save Changes
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <Label htmlFor="businessName">Business Name</Label>
              <Input
                id="businessName"
                value={settings.businessName}
                onChange={(event) => updateSettingDraft({ businessName: event.target.value })}
                placeholder="Enter your business name"
              />
            </div>
            <div>
              <Label htmlFor="slotDuration">Appointment Duration</Label>
              <Select
                value={settings.slotDuration.toString()}
                onValueChange={(value) => updateSettingDraft({ slotDuration: Number(value) })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DURATION_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value.toString()}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="bookingHorizonDays">How far ahead patients can book</Label>
              <Select value={String(settings.bookingHorizonDays)} onValueChange={(value) => updateSettingDraft({ bookingHorizonDays: Number(value) })}>
                <SelectTrigger id="bookingHorizonDays"><SelectValue /></SelectTrigger>
                <SelectContent>{[14, 30, 60, 90, 120, 180].map((days) => <SelectItem key={days} value={String(days)}>{days} days</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <Label htmlFor="description">Description</Label>
              <Input
                id="description"
                value={settings.description}
                onChange={(event) => updateSettingDraft({ description: event.target.value })}
                placeholder="Brief description of your service"
              />
            </div>
            <div>
              <Label htmlFor="timezone">Timezone</Label>
              <Input
                id="timezone"
                value={settings.timezone}
                onChange={(event) => updateSettingDraft({ timezone: event.target.value })}
                placeholder="Africa/Johannesburg"
              />
            </div>
          </div>

          <div>
              <Label htmlFor="ownerEmail" className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-muted-foreground" />
                Notification Email *
            </Label>
            <Input
              id="ownerEmail"
              type="email"
              required
              value={settings.ownerEmail || ''}
              onChange={(event) => updateSettingDraft({ ownerEmail: event.target.value })}
              placeholder="owner@example.com"
              className="w-full"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-muted-foreground" />
            Working Hours
          </CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => toggleAllDays(true)}>
              Enable All Days
            </Button>
            <Button variant="outline" size="sm" onClick={() => toggleAllDays(false)}>
              Disable All Days
            </Button>
            <Button variant="outline" size="sm" onClick={setAllSameHours}>
              Copy Monday Hours
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {DAYS.map((day, index) => {
              const workingHour = settings.workingHours[index];
              return (
                <div
                  key={day}
                  className="grid grid-cols-1 items-center gap-4 rounded-lg glass-surface p-4 md:grid-cols-5"
                >
                  <div className="flex items-center space-x-2">
                    <Switch
                      checked={workingHour.enabled}
                      onCheckedChange={(checked) => updateWorkingHour(index, 'enabled', checked)}
                    />
                    <Label className="min-w-[80px] font-medium">{day}</Label>
                  </div>

                  <div className="grid grid-cols-2 gap-2 md:col-span-2">
                    <div>
                      <Label className="text-xs text-muted-foreground">Start Time</Label>
                      <Input
                        type="time"
                        value={workingHour.startTime}
                        onChange={(event) => updateWorkingHour(index, 'startTime', event.target.value)}
                        disabled={!workingHour.enabled}
                      />
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">End Time</Label>
                      <Input
                        type="time"
                        value={workingHour.endTime}
                        onChange={(event) => updateWorkingHour(index, 'endTime', event.target.value)}
                        disabled={!workingHour.enabled}
                      />
                    </div>
                  </div>

                  <div className="text-sm text-muted-foreground md:col-span-2">
                    {workingHour.enabled ? (
                      <span className="text-foreground">
                        Open {workingHour.startTime} - {workingHour.endTime}
                      </span>
                    ) : (
                      <span>Closed</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>
    </div>
  );
};
