"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Users } from "lucide-react";
import NavBar from "@/components/NavBar/NavBar";
import useLockBodyScroll from "@/hooks/useLockBodyScroll";
import { getCurrentUser } from "@/services/authService";
import {
  createAppointment,
  deleteAppointment,
  getAppointmentById,
  getAppointments,
  getPendingAppointments,
  updateAppointment,
  updateAppointmentOwners,
} from "@/services/appointmentService";
import { getAppointmentOwners } from "@/services/userAdminService";
import { canUseSchedule, isAdminOrOwner } from "@/lib/authz";
import {
  createBrowserPushSubscription,
  getBrowserPushSubscription,
  getPushConfig,
  getPushPreferences,
  isPushNotificationSupported,
  removePushSubscription,
  savePushSubscription,
  updatePushPreferences,
} from "@/services/pushNotificationService";
import styles from "./page.module.css";

const days = ["Pon", "Uto", "Sri", "Čet", "Pet", "Sub", "Ned"];
const defaultPushPreferences = {
  notifyOnAppointmentCreated: true,
  notifyOnAppointmentUpdated: true,
  notifyOnAppointmentDeleted: true,
};

function normalizePushPreferences(value) {
  return {
    endpoint: value?.endpoint ?? value?.Endpoint ?? "",
    notifyOnAppointmentCreated:
      value?.notifyOnAppointmentCreated ?? value?.NotifyOnAppointmentCreated ?? false,
    notifyOnAppointmentUpdated:
      value?.notifyOnAppointmentUpdated ?? value?.NotifyOnAppointmentUpdated ?? false,
    notifyOnAppointmentDeleted:
      value?.notifyOnAppointmentDeleted ?? value?.NotifyOnAppointmentDeleted ?? false,
  };
}

function currentBrowserLabel() {
  if (typeof navigator === "undefined") return "ovaj preglednik";

  const userAgent = navigator.userAgent;
  if (/Edg\//.test(userAgent)) return "Microsoft Edge";
  if (/OPR\//.test(userAgent)) return "Opera";
  if (/Firefox\//.test(userAgent)) return "Firefox";
  if (/CriOS\//.test(userAgent)) return "Chrome na iOS-u";
  if (/Chrome\//.test(userAgent)) return "Google Chrome";
  if (/Safari\//.test(userAgent)) return "Safari";
  return "ovaj preglednik";
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function mondayOf(date) {
  const result = new Date(date);
  const day = result.getDay() || 7;
  result.setDate(result.getDate() - day + 1);
  result.setHours(0, 0, 0, 0);
  return result;
}

function dateTimeValue(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date;
}

function localTime(value) {
  const date = dateTimeValue(value);
  return date
    ? date.toLocaleTimeString("hr-HR", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
    : "";
}

function getAppointmentFormWarning(form) {
  if (!form) return "";

  const title = String(form.title ?? "").trim();
  const notes = String(form.notes ?? "");
  if (!title) return "Unesite naslov termina.";
  if (title.length > 200) return "Naslov može imati najviše 200 znakova.";
  if (notes.length > 2000) return "Bilješke mogu imati najviše 2000 znakova.";

  const hasDate = Boolean(form.date);
  const hasStartTime = Boolean(form.startTime);
  const hasStart = hasDate && hasStartTime;
  const hasEndDate = Boolean(form.repeatEndDate);
  const hasEndTime = Boolean(form.endTime);

  if (hasDate !== hasStartTime)
    return "Unesite i datum i vrijeme početka.";
  if ((!form.isPending || form.id) && !hasStart)
    return "Za spremanje termina unesite datum i vrijeme početka.";
  if (hasEndTime && !hasEndDate)
    return "Za vrijeme završetka unesite datum završetka.";

  const startDate = hasStart ? new Date(`${form.date}T${form.startTime}`) : null;
  const endDate = hasEndDate && hasEndTime
    ? new Date(`${form.repeatEndDate}T${form.endTime}`)
    : null;
  const repeatUntil = hasEndDate && !hasEndTime
    ? new Date(`${form.repeatEndDate}T12:00:00`)
    : null;

  if (
    (startDate && Number.isNaN(startDate.getTime())) ||
    (endDate && Number.isNaN(endDate.getTime())) ||
    (repeatUntil && Number.isNaN(repeatUntil.getTime()))
  )
    return "Unesite ispravan datum i vrijeme termina.";
  if (endDate && startDate && endDate <= startDate)
    return "Završetak mora biti nakon početka.";
  if (repeatUntil && startDate && dateKey(repeatUntil) < dateKey(startDate))
    return "Datum završetka mora biti na dan početka ili nakon njega.";

  return "";
}

function normalize(item) {
  return {
    id: item?.id ?? item?.Id,
    title: item?.title ?? item?.Title ?? "",
    startAt: item?.startAt ?? item?.StartAt,
    endAt: item?.endAt ?? item?.EndAt,
    repeatUntil: item?.repeatUntil ?? item?.RepeatUntil,
    notes: item?.notes ?? item?.Notes ?? "",
    createdByUserId: item?.createdByUserId ?? item?.CreatedByUserId,
    createdByName: item?.createdByName ?? item?.CreatedByName ?? "",
    createdByColor: item?.createdByColor ?? item?.CreatedByColor ?? "#91120c",
    owners: (Array.isArray(item?.owners ?? item?.Owners) ? item.owners ?? item.Owners : []).map(
      (owner) => ({
        userId: owner?.userId ?? owner?.UserId,
        name: owner?.name ?? owner?.Name ?? "",
        color: owner?.color ?? owner?.Color ?? "#91120c",
      }),
    ),
  };
}

// Owners of a term; falls back to the creator for payloads without the owners list.
function getOwners(appointment) {
  if (appointment?.owners?.length) return appointment.owners;
  return [
    {
      userId: appointment?.createdByUserId,
      name: appointment?.createdByName ?? "",
      color: appointment?.createdByColor ?? "#91120c",
    },
  ];
}

function isJointAppointment(appointment) {
  return getOwners(appointment).length > 1;
}

function isAppointmentOwner(appointment, user) {
  const currentId = String(user?.id ?? user?.Id ?? "").toLowerCase();
  if (!currentId) return false;
  return getOwners(appointment).some(
    (owner) => String(owner.userId ?? "").toLowerCase() === currentId,
  );
}

function ownerNames(appointment) {
  return getOwners(appointment)
    .map((owner) => owner.name)
    .filter(Boolean);
}

function ownerNamesLabel(appointment) {
  return ownerNames(appointment).join(", ");
}

function initialsOf(name) {
  return String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
}

function hexToRgb(hex) {
  const value = String(hex || "").replace("#", "");
  const n = parseInt(value.length === 3 ? value.split("").map((c) => c + c).join("") : value, 16);
  return Number.isNaN(n) ? null : { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function averageHexColor(colors) {
  const rgbs = colors.map(hexToRgb).filter(Boolean);
  if (!rgbs.length) return "#91120c";
  const avg = rgbs.reduce((acc, c) => ({ r: acc.r + c.r, g: acc.g + c.g, b: acc.b + c.b }), { r: 0, g: 0, b: 0 });
  const to2 = (v) => Math.round(v / rgbs.length).toString(16).padStart(2, "0");
  return `#${to2(avg.r)}${to2(avg.g)}${to2(avg.b)}`;
}

// Joint terms: the card keeps the normal calm tint, but blended from the AVERAGE
// of the owners' colors (so the background stays easy on the eyes), while the
// vivid per-owner colors live in the left-edge strip (--joint-strip) and badges.
function appointmentJointStyle(appointment) {
  const owners = getOwners(appointment);
  if (owners.length <= 1) return {};
  const colors = owners.map((owner) => owner.color || "#91120c");
  const average = averageHexColor(colors);
  return {
    "--appointment-color": average,
    "--pending-color": average,
    "--joint-strip": `linear-gradient(180deg, ${colors.join(", ")})`,
  };
}

// Colored initial badges for joint terms — overlapping avatar stack, one circle
// per owner, in owner order (matching the left-edge strip and gradient segments).
function OwnerBadges({ appointment }) {
  const owners = getOwners(appointment);
  if (owners.length <= 1) return null;
  const visible = owners.slice(0, 4);
  return (
    <span className={styles.ownerBadges}>
      <Users size={13} className={styles.ownerBadgesIcon} aria-hidden="true" />
      {visible.map((owner) => (
        <span
          key={owner.userId}
          className={styles.ownerBadge}
          style={{ backgroundColor: owner.color }}
          title={owner.name}
        >
          {initialsOf(owner.name)}
        </span>
      ))}
      {owners.length > visible.length ? (
        <span className={styles.ownerBadgeMore}>
          +{owners.length - visible.length}
        </span>
      ) : null}
    </span>
  );
}

function ownerCaption(appointment) {
  if (isJointAppointment(appointment)) {
    return `Zajednički: ${ownerNamesLabel(appointment)}`;
  }
  return appointment.createdByName;
}

function appointmentTooltip(appointment, editable) {
  if (isJointAppointment(appointment)) {
    return `Zajednički termin: ${ownerNamesLabel(appointment)}`;
  }
  return editable ? "Uredi termin" : "Termin drugog korisnika";
}

// Extracts a human-readable message from an axios error response: plain-string
// bodies (BadRequest("...") on the API), { message } JSON, or ProblemDetails
// ({ title, errors }). Falls back to the given text plus the HTTP status so the
// real failure (e.g. 404 when the backend lacks the route) is visible in the UI.
function apiErrorMessage(response, fallback) {
  const data = response?.data;
  const status = response?.status;
  const suffix = status ? ' (HTTP ' + status + ')' : '';
  if (typeof data === 'string' && data.trim()) return data.trim() + suffix;
  if (typeof data?.message === 'string' && data.message.trim()) return data.message.trim() + suffix;
  if (typeof data?.title === 'string' && data.title.trim()) {
    const details = data.errors
      ? Object.values(data.errors).flat().filter(Boolean).join(' ')
      : '';
    return (details ? data.title + ' ' + details : data.title) + suffix;
  }
  return fallback + suffix;
}

function occursOnDay(appointment, dayKey) {
  const start = dateTimeValue(appointment.startAt);
  if (!start) return false;
  const startKey = dateKey(start);
  if (startKey === dayKey) return true;
  const end = dateTimeValue(appointment.endAt);
  if (end) return dayKey > startKey && dayKey <= dateKey(end);
  const until = dateTimeValue(appointment.repeatUntil);
  if (!until) return false;
  return dayKey > startKey && dayKey <= dateKey(until);
}

export default function SchedulePage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [month, setMonth] = useState(() => new Date());
  const [appointments, setAppointments] = useState([]);
  const [pendingAppointments, setPendingAppointments] = useState([]);
  const [selectedDate, setSelectedDate] = useState("");
  const [form, setForm] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [pushSupported, setPushSupported] = useState(null);
  const [pushPreferences, setPushPreferences] = useState(null);
  const [pushLoading, setPushLoading] = useState(false);
  const [pushSaving, setPushSaving] = useState(false);
  const [pushError, setPushError] = useState("");
  const [browserLabel, setBrowserLabel] = useState("ovaj preglednik");
  const [isMobile, setIsMobile] = useState(false);
  const [mobileDay, setMobileDay] = useState(() => dateKey(new Date()));
  const [mobileView, setMobileView] = useState("grid");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [showPending, setShowPending] = useState(false);
  const [showCreateMenu, setShowCreateMenu] = useState(false);
  const [ownerTransfer, setOwnerTransfer] = useState(null);
  const [loadingOwnerTransfer, setLoadingOwnerTransfer] = useState(false);
  const [savingOwnerTransfer, setSavingOwnerTransfer] = useState(false);
  const createMenuRef = useRef(null);

  useLockBodyScroll(Boolean(form || confirmingDelete || ownerTransfer));

  const displayMonth = useMemo(
    () => new Date(month.getFullYear(), month.getMonth(), 1),
    [month],
  );

  const monthDays = useMemo(() => {
    const monthStart = new Date(
      displayMonth.getFullYear(),
      displayMonth.getMonth(),
      1,
    );
    const gridStart = mondayOf(monthStart);
    const monthEnd = new Date(
      displayMonth.getFullYear(),
      displayMonth.getMonth() + 1,
      0,
    );
    // End the grid on the Sunday of the week containing the month's last day,
    // so months that fit into 4 or 5 weeks don't render an extra row of the
    // next month (a 31-day month starting on a weekend can still need 6).
    const gridEnd = new Date(monthEnd);
    gridEnd.setDate(monthEnd.getDate() + (7 - (monthEnd.getDay() || 7)));
    const dayCount =
      Math.round((gridEnd - gridStart) / (24 * 60 * 60 * 1000)) + 1;
    return Array.from({ length: dayCount }, (_, index) => {
      const date = new Date(gridStart);
      date.setDate(gridStart.getDate() + index);
      return { label: days[index % 7], date, key: dateKey(date) };
    });
  }, [displayMonth]);

  const visibleStart = monthDays[0].date;
  const visibleEnd = new Date(monthDays[monthDays.length - 1].date);
  visibleEnd.setDate(visibleEnd.getDate() + 1);
  const accountEmail = currentUser?.email ?? currentUser?.Email ?? "trenutni račun";
  const todayKey = dateKey(new Date());

  // Mobile day view: the 7-day week strip containing the selected day
  const mobileWeekDays = useMemo(() => {
    const selected = dateTimeValue(mobileDay) || new Date();
    const monday = mondayOf(selected);
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(monday);
      date.setDate(monday.getDate() + index);
      return { label: days[index], date, key: dateKey(date) };
    });
  }, [mobileDay]);

  // Appointments that occur on the mobile-selected day
  const mobileDayAppointments = useMemo(
    () => appointments.filter((a) => occursOnDay(a, mobileDay)),
    [appointments, mobileDay],
  );

  // Patches the edited appointment into local state instead of refetching the whole range.
  const applyAppointmentUpdate = (rawAppointment) => {
    const saved = normalize(rawAppointment);
    const isPending = !saved.startAt;
    setAppointments((prev) => {
      const filtered = prev.filter((item) => item.id !== saved.id);
      return isPending ? filtered : [...filtered, saved];
    });
    setPendingAppointments((prev) => {
      const filtered = prev.filter((item) => item.id !== saved.id);
      return isPending ? [...filtered, saved] : filtered;
    });
  };

  const removeAppointmentFromState = (id) => {
    setAppointments((prev) => prev.filter((item) => item.id !== id));
    setPendingAppointments((prev) => prev.filter((item) => item.id !== id));
  };

  const load = async () => {
    setLoading(true);
    setError("");
    const [rangeResponse, pendingResponse] = await Promise.all([
      getAppointments(visibleStart.toISOString(), visibleEnd.toISOString()),
      getPendingAppointments(),
    ]);
    if (rangeResponse?.status >= 200 && rangeResponse.status < 300) {
      setAppointments(
        (Array.isArray(rangeResponse.data) ? rangeResponse.data : []).map(
          normalize,
        ),
      );
    } else {
      setAppointments([]);
      setError(
        apiErrorMessage(rangeResponse, "Greška pri dohvaćanju rasporeda."),
      );
    }
    if (pendingResponse?.status >= 200 && pendingResponse.status < 300) {
      setPendingAppointments(
        (Array.isArray(pendingResponse.data) ? pendingResponse.data : []).map(
          normalize,
        ),
      );
    } else {
      setPendingAppointments([]);
    }
    setLoading(false);
  };

  useEffect(() => {
    let cancelled = false;
    getCurrentUser().then((response) => {
      if (cancelled) return;
      if (!response?.data) {
        router.replace("/auth?from=/schedule");
        return;
      }
      setCurrentUser(response.data);
      setAuthChecked(true);
    });
    return () => {
      cancelled = true;
    };
  }, [router]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px), (pointer: coarse)");
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    setBrowserLabel(currentBrowserLabel());
  }, []);

  useEffect(() => {
    if (!showCreateMenu) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!createMenuRef.current?.contains(event.target))
        setShowCreateMenu(false);
    };
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setShowCreateMenu(false);
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [showCreateMenu]);

  useEffect(() => {
    if (currentUser && canUseSchedule(currentUser)) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser, month]);

  useEffect(() => {
    if (!currentUser) return undefined;

    let cancelled = false;
    const loadPushPreferences = async () => {
      if (!isPushNotificationSupported()) {
        if (!cancelled) {
          setPushSupported(false);
          setPushLoading(false);
        }
        return;
      }

      setPushSupported(true);
      setPushLoading(true);
      setPushError("");
      try {
        const subscription = await getBrowserPushSubscription();
        if (!subscription) {
          if (!cancelled) setPushPreferences(null);
          return;
        }

        const response = await getPushPreferences(subscription.endpoint);
        if (!cancelled) {
          setPushPreferences(
            response?.status >= 200 && response.status < 300
              ? normalizePushPreferences(response.data)
              : null,
          );
        }
      } catch {
        if (!cancelled)
          setPushError("Obavijesti nisu dostupne u ovom pregledniku.");
      } finally {
        if (!cancelled) setPushLoading(false);
      }
    };

    loadPushPreferences();
    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  const togglePushNotifications = async (enabled) => {
    setPushSaving(true);
    setPushError("");
    try {
      if (!enabled) {
        const subscription = await getBrowserPushSubscription();
        const endpoint = subscription?.endpoint || pushPreferences?.endpoint;
        if (endpoint) {
          const response = await removePushSubscription(endpoint);
          if (response?.status && response.status !== 204 && response.status !== 404)
            throw new Error("Spremanje promjene nije uspjelo.");
        }
        await subscription?.unsubscribe();
        setPushPreferences(null);
        return;
      }

      const configResponse = await getPushConfig();
      const publicKey = configResponse?.data?.publicKey ?? configResponse?.data?.PublicKey;
      if (configResponse?.status < 200 || configResponse.status >= 300 || !publicKey)
        throw new Error(apiErrorMessage(configResponse, "Web Push nije konfiguriran."));

      const subscription = await createBrowserPushSubscription(publicKey);
      const response = await savePushSubscription(subscription, defaultPushPreferences);
      if (response?.status < 200 || response.status >= 300)
        throw new Error(apiErrorMessage(response, "Spremanje obavijesti nije uspjelo."));

      setPushPreferences(normalizePushPreferences(response.data));
    } catch (pushException) {
      setPushError(pushException.message || "Promjena obavijesti nije uspjela.");
    } finally {
      setPushSaving(false);
    }
  };

  const changePushPreference = async (key, value) => {
    if (!pushPreferences) return;

    const previous = pushPreferences;
    const updated = { ...previous, [key]: value };
    setPushPreferences(updated);
    setPushSaving(true);
    setPushError("");
    const response = await updatePushPreferences(updated.endpoint, updated);
    if (response?.status !== 204) {
      setPushPreferences(previous);
      setPushError(apiErrorMessage(response, "Spremanje obavijesti nije uspjelo."));
    }
    setPushSaving(false);
  };

  const movePeriod = (amount) => {
    const next = new Date(month.getFullYear(), month.getMonth() + amount, 1);
    setMonth(next);
    setMobileDay(dateKey(next));
  };

  const openCreate = (date = selectedDate || dateKey(new Date())) => {
    setError("");
    setForm({
      id: "",
      title: "",
      date,
      startTime: "08:00",
      endTime: "",
      repeatEndDate: "",
      notes: "",
      canDelete: false,
      isPending: false,
    });
  };

  const openCreatePending = () => {
    setError("");
    setForm({
      id: "",
      title: "",
      date: "",
      startTime: "",
      endTime: "",
      repeatEndDate: "",
      notes: "",
      canDelete: false,
      isPending: true,
    });
  };

  const openCreateForDay = (date) => {
    setSelectedDate(date);
    openCreate(date);
  };

  const openEdit = (appointment) => {
    setError("");
    const start = dateTimeValue(appointment.startAt);
    const end = dateTimeValue(appointment.endAt);
    const repeatUntil = dateTimeValue(appointment.repeatUntil);
    const isPending = !appointment.startAt;
    const isOwner = isAppointmentOwner(appointment, currentUser);
    const editable = isPending || isOwner || isAdminOrOwner(currentUser);
    const canDelete = isPending || isOwner || isAdminOrOwner(currentUser);
    setForm({
      id: appointment.id,
      title: appointment.title,
      date: start ? dateKey(start) : "",
      startTime: start ? start.toTimeString().slice(0, 5) : isPending ? "08:00" : "",
      endTime: end ? end.toTimeString().slice(0, 5) : "",
      repeatEndDate: end ? dateKey(end) : repeatUntil ? dateKey(repeatUntil) : "",
      notes: appointment.notes || "",
      canDelete,
      readOnly: !editable,
      isPending,
      createdByName: appointment.createdByName,
      owners: getOwners(appointment),
    });
  };

  const remove = async () => {
    if (!form?.id || !form.canDelete) return;
    setSaving(true);
    setError("");
    const response = await deleteAppointment(form.id);
    if (
      response?.status === 204 ||
      (response?.status >= 200 && response.status < 300)
    ) {
      setConfirmingDelete(false);
      removeAppointmentFromState(form.id);
      setForm(null);
    } else {
      setConfirmingDelete(false);
      setError(apiErrorMessage(response, "Greška pri brisanju termina."));
    }
    setSaving(false);
  };

  const resetToPending = async () => {
    if (!form?.id) return;
    setSaving(true);
    setError("");
    const payload = {
      title: form.title,
      startAt: null,
      endAt: null,
      repeatUntil: null,
      notes: form.notes,
    };
    const response = await updateAppointment(form.id, payload);
    if (response?.status >= 200 && response.status < 300) {
      applyAppointmentUpdate(response.data);
      setForm(null);
    } else {
      setError(apiErrorMessage(response, "Greška pri resetiranju termina."));
    }
    setSaving(false);
  };

  const openOwnerTransfer = async () => {
    if (!form?.id) return;
    setError("");
    const currentOwnerIds = (form.owners ?? []).map((owner) =>
      String(owner.userId),
    );
    setOwnerTransfer({
      appointmentId: form.id,
      title: form.title,
      candidates: [],
      ownerUserIds: currentOwnerIds,
    });
    setLoadingOwnerTransfer(true);
    const response = await getAppointmentOwners();
    if (response?.status >= 200 && response.status < 300) {
      const candidates = (
        Array.isArray(response.data) ? response.data : []
      ).map((user) => ({
        id: user?.id ?? user?.Id,
        firstName: user?.firstName ?? user?.FirstName ?? "",
        lastName: user?.lastName ?? user?.LastName ?? "",
        color: user?.color ?? user?.Color ?? "#91120c",
        role:
          user?.role?.name ??
          user?.role?.Name ??
          user?.Role?.name ??
          user?.Role?.Name ??
          "",
      }));
      setOwnerTransfer((transfer) =>
        transfer ? { ...transfer, candidates } : null,
      );
    } else {
      setOwnerTransfer(null);
      setError(apiErrorMessage(response, "Greška pri dohvaćanju korisnika."));
    }
    setLoadingOwnerTransfer(false);
  };

  const toggleOwnerCandidate = (candidateId) => {
    setOwnerTransfer((transfer) => {
      if (!transfer) return transfer;
      const id = String(candidateId);
      const selected = transfer.ownerUserIds.includes(id)
        ? transfer.ownerUserIds.filter((ownerId) => ownerId !== id)
        : [...transfer.ownerUserIds, id];
      return { ...transfer, ownerUserIds: selected };
    });
  };

  const confirmOwnerTransfer = async () => {
    if (!ownerTransfer?.ownerUserIds?.length) {
      setError("Odaberite barem jednog vlasnika termina.");
      return;
    }
    setSavingOwnerTransfer(true);
    setError("");
    const response = await updateAppointmentOwners(
      ownerTransfer.appointmentId,
      ownerTransfer.ownerUserIds,
    );
    if (response?.status >= 200 && response.status < 300) {
      const updated = await getAppointmentById(ownerTransfer.appointmentId);
      if (updated?.status >= 200 && updated.status < 300) {
        applyAppointmentUpdate(updated.data);
      }
      setOwnerTransfer(null);
      setForm(null);
    } else {
      setOwnerTransfer(null);
      setError(
        apiErrorMessage(response, "Greška pri promjeni vlasnika termina."),
      );
    }
    setSavingOwnerTransfer(false);
  };

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    const validationWarning = getAppointmentFormWarning(form);
    if (validationWarning) {
      setError(validationWarning);
      return;
    }

    const hasStart = Boolean(form.date && form.startTime);
    const hasEndDate = Boolean(form.repeatEndDate);
    const hasEndTime = Boolean(form.endTime);
    const hasEnd = hasEndDate && hasEndTime;
    if (
      (!hasStart && (!form.isPending || form.date || form.startTime))
    ) {
      setError("Za spremanje termina unesite datum i vrijeme početka.");
      return;
    }
    if (form.id && form.isPending && !hasStart) {
      setError("Za spremanje termina unesite datum i vrijeme početka.");
      return;
    }
    if (hasEndTime && !hasEndDate) {
      setError("Za vrijeme završetka unesite datum završetka.");
      return;
    }
    const startDate = hasStart
      ? new Date(`${form.date}T${form.startTime}`)
      : null;
    const endDate = hasEnd
      ? new Date(`${form.repeatEndDate}T${form.endTime}`)
      : null;
    if (
      (startDate && Number.isNaN(startDate.getTime())) ||
      (endDate && Number.isNaN(endDate.getTime()))
    ) {
      setError("Neispravan datum ili vrijeme termina.");
      return;
    }
    if (endDate && startDate && endDate <= startDate) {
      setError("Završetak mora biti nakon početka.");
      return;
    }
    const repeatUntil = hasEndDate && !hasEndTime
      ? new Date(`${form.repeatEndDate}T12:00:00`)
      : null;
    if (repeatUntil && Number.isNaN(repeatUntil.getTime())) {
      setError("Neispravan datum završetka termina.");
      return;
    }
    if (
      repeatUntil &&
      startDate &&
      dateKey(repeatUntil) < dateKey(startDate)
    ) {
      setError("Datum završetka mora biti na dan početka ili nakon njega.");
      return;
    }
    setSaving(true);
    const payload = {
      title: form.title,
      startAt: startDate ? startDate.toISOString() : null,
      endAt: endDate ? endDate.toISOString() : null,
      repeatUntil: repeatUntil ? repeatUntil.toISOString() : null,
      notes: form.notes,
    };
    const response = form.id
      ? await updateAppointment(form.id, payload)
      : await createAppointment(payload);
    if (response?.status >= 200 && response.status < 300) {
      const completedPendingAppointment = form.id && form.isPending && startDate;
      applyAppointmentUpdate(response.data);
      setForm(null);
      if (completedPendingAppointment) {
        setSelectedDate(dateKey(startDate));
        setMonth(new Date(startDate.getFullYear(), startDate.getMonth(), 1));
      }
    } else {
      setError(apiErrorMessage(response, "Greška pri spremanju termina."));
    }
    setSaving(false);
  };

  const appointmentFormWarning = form?.readOnly
    ? ""
    : getAppointmentFormWarning(form);

  if (!authChecked) {
    return (
      <>
        <NavBar />
        <main className={styles.container}>
          <div className={styles.card}>Učitavanje...</div>
        </main>
      </>
    );
  }

  if (!canUseSchedule(currentUser)) {
    return (
      <>
        <NavBar />
        <main className={styles.container}>
          <div className={styles.card}>
            Nemate ovlasti za pristup rasporedu.
          </div>
        </main>
      </>
    );
  }

  // Mobile day view — week strip + full-size appointment cards.
  // Rendered at the top of the page (under the header) when the user
  // toggles to "Dan" on a phone.
  const mobileDayViewContent = (
    <div className={styles.mobileDayView}>
      {/* Week strip — horizontal day selector */}
      <div className={styles.weekStrip} role="tablist" aria-label="Odabir dana">
        {mobileWeekDays.map((day) => {
          const hasAppointments = appointments.some((a) =>
            occursOnDay(a, day.key),
          );
          return (
            <button
              key={day.key}
              type="button"
              role="tab"
              aria-selected={day.key === mobileDay}
              className={`${styles.weekDay} ${day.key === mobileDay ? styles.weekDaySelected : ""} ${day.key === todayKey ? styles.weekDayToday : ""}`}
              onClick={() => setMobileDay(day.key)}
            >
              <span className={styles.weekDayLabel}>{day.label}</span>
              <strong className={styles.weekDayNumber}>
                {day.date.getDate()}
              </strong>
              {hasAppointments ? (
                <span
                  className={styles.weekDayDot}
                  aria-hidden="true"
                />
              ) : (
                <span className={styles.weekDayDotPlaceholder} aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>

      {/* Day header with date and add button */}
      <div className={styles.mobileDayHeader}>
        <h2 className={styles.mobileDayTitle}>
          {dateTimeValue(mobileDay)
            ? dateTimeValue(mobileDay).toLocaleDateString("hr-HR", {
                weekday: "long",
                day: "numeric",
                month: "long",
              })
            : mobileDay}
        </h2>
        <button
          type="button"
          className={styles.mobileDayAddButton}
          onClick={() => openCreateForDay(mobileDay)}
        >
          + Novi termin
        </button>
      </div>

      {/* Appointments for the selected day — full-width readable cards */}
      {mobileDayAppointments.length === 0 ? (
        <div className={styles.mobileDayEmpty}>
          <p>Nema termina za ovaj dan.</p>
          <button
            type="button"
            className={styles.mobileDayEmptyButton}
            onClick={() => openCreateForDay(mobileDay)}
          >
            Dodaj termin
          </button>
        </div>
      ) : (
        <div className={styles.mobileDayList}>
          {mobileDayAppointments.map((appointment) => {
            const editable = isAppointmentOwner(appointment, currentUser);
            const owners = getOwners(appointment);
            return (
              <button
                type="button"
                key={appointment.id}
                className={`${styles.mobileAppointmentCard} ${isJointAppointment(appointment) ? styles.joint : ""}`}
                style={{
                  "--appointment-color": owners[0]?.color ?? appointment.createdByColor,
                  ...appointmentJointStyle(appointment),
                }}
                onClick={() => openEdit(appointment)}
                title={appointmentTooltip(appointment, editable)}
              >
                <span className={styles.mobileAppointmentTime}>
                  {localTime(appointment.startAt)}
                  {appointment.endAt
                    ? ` – ${localTime(appointment.endAt)}`
                    : ""}
                </span>
                <strong className={styles.mobileAppointmentTitle}>
                  {appointment.title}
                </strong>
                {appointment.notes ? (
                  <span className={styles.mobileAppointmentNotes}>
                    {appointment.notes}
                  </span>
                ) : null}
                <small className={styles.mobileAppointmentCreator}>
                  {ownerCaption(appointment)}
                </small>
                <OwnerBadges appointment={appointment} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  // Month grid — the original calendar layout.
  // Shown on desktop always, on mobile when "Mreža" view is selected.
  const monthGridContent = (
    <div
      className={`${styles.grid} ${styles.calendarView} ${styles.monthGrid}`}
    >
      {monthDays.map((day) => (
        <div
          className={`${styles.day} ${day.date.getMonth() !== displayMonth.getMonth() ? styles.outsideMonth : ""}`}
          key={day.key}
        >
          <button
            type="button"
            className={`${styles.dayHeader} ${selectedDate === day.key ? styles.selected : ""} ${day.key === todayKey ? styles.isToday : ""}`}
            onClick={() => openCreateForDay(day.key)}
          >
            <strong>{day.date.getDate()}</strong>
            <span>{day.label}</span>
          </button>
          <div
            className={styles.dayBody}
            onClick={() => {
              if (!isMobile) openCreateForDay(day.key);
            }}
          >
            {appointments
              .filter((appointment) =>
                occursOnDay(appointment, day.key),
              )
              .map((appointment) => {
                const editable = isAppointmentOwner(appointment, currentUser);
                const owners = getOwners(appointment);
                return (
                  <button
                    type="button"
                    key={appointment.id}
                    className={`${styles.appointment} ${isJointAppointment(appointment) ? styles.joint : ""}`}
                    style={{
                      "--appointment-color": owners[0]?.color ?? appointment.createdByColor,
                      ...appointmentJointStyle(appointment),
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      openEdit(appointment);
                    }}
                    title={appointmentTooltip(appointment, editable)}
                  >
                    <span className={styles.time}>
                      {localTime(appointment.startAt)}
                      {appointment.endAt
                        ? `–${localTime(appointment.endAt)}`
                        : ""}
                    </span>
                    <strong>{appointment.title}</strong>
                    <small>{ownerCaption(appointment)}</small>
                    <OwnerBadges appointment={appointment} />
                  </button>
                );
              })}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <>
      <NavBar />
      <main className={styles.container}>
        <div className={styles.card}>
          <div className={styles.header}>
            <div>
              <h1 className={styles.title}>Raspored</h1>
              <p className={styles.subtitle}>
                {displayMonth.toLocaleDateString("hr-HR", {
                  month: "long",
                  year: "numeric",
                })}
              </p>
            </div>
            <div className={styles.actions}>
              <button type="button" onClick={() => movePeriod(-1)}>
                Prethodni
              </button>
              <button
                type="button"
                onClick={() => {
                  setMonth(new Date());
                  setMobileDay(dateKey(new Date()));
                }}
              >
                Danas
              </button>
              <button type="button" onClick={() => movePeriod(1)}>
                Sljedeći
              </button>
            </div>
          </div>
          {isMobile ? (
            <div className={styles.viewToggle} role="tablist" aria-label="Prikaz rasporeda">
              <button
                type="button"
                role="tab"
                aria-selected={mobileView === "grid"}
                className={`${styles.viewToggleButton} ${mobileView === "grid" ? styles.viewToggleButtonActive : ""}`}
                onClick={() => setMobileView("grid")}
              >
                Mreža
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mobileView === "day"}
                className={`${styles.viewToggleButton} ${mobileView === "day" ? styles.viewToggleButtonActive : ""}`}
                onClick={() => setMobileView("day")}
              >
                Dan
              </button>
            </div>
          ) : null}
          <div className={styles.pushNotifications} aria-labelledby="push-notifications-title">
            <div className={styles.pushNotificationsHeader}>
              <div>
                <h2 id="push-notifications-title">Obavijesti rasporeda</h2>
                <p>Račun: {accountEmail} · Uređaj/preglednik: {browserLabel}</p>
              </div>
              {pushSupported === true ? (
                <label className={styles.pushMasterToggle}>
                  <input
                    type="checkbox"
                    checked={Boolean(pushPreferences)}
                    disabled={pushLoading || pushSaving}
                    onChange={(event) => togglePushNotifications(event.target.checked)}
                  />
                  <span>Uključi obavijesti</span>
                </label>
              ) : null}
            </div>
            {pushSupported === false ? (
              <p className={styles.pushNotice}>Ovaj preglednik ne podržava obavijesti rasporeda.</p>
            ) : null}
            {pushError ? <p className={styles.pushError} role="alert">{pushError}</p> : null}
            {pushPreferences ? (
              <div className={styles.pushPreferenceList}>
                <label>
                  <input
                    type="checkbox"
                    checked={pushPreferences.notifyOnAppointmentCreated}
                    disabled={pushSaving}
                    onChange={(event) => changePushPreference("notifyOnAppointmentCreated", event.target.checked)}
                  />
                  <span>Novi termin</span>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={pushPreferences.notifyOnAppointmentUpdated}
                    disabled={pushSaving}
                    onChange={(event) => changePushPreference("notifyOnAppointmentUpdated", event.target.checked)}
                  />
                  <span>Promjena ili zakazivanje termina</span>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={pushPreferences.notifyOnAppointmentDeleted}
                    disabled={pushSaving}
                    onChange={(event) => changePushPreference("notifyOnAppointmentDeleted", event.target.checked)}
                  />
                  <span>Obrisani termin</span>
                </label>
              </div>
            ) : null}
          </div>
          {error ? <div className={styles.error}>{error}</div> : null}
          {pendingAppointments.length > 0 ? (
            <div className={styles.pendingSection}>
              <div
                className={styles.pendingHeader}
                onClick={() => {
                  if (!isMobile) setShowPending((value) => !value);
                }}
              >
                <h2 className={styles.pendingTitle}>
                  Termini na čekanju ({pendingAppointments.length})
                </h2>
                <button
                  type="button"
                  className={styles.pendingToggle}
                  aria-expanded={showPending}
                  onClick={(event) => {
                    event.stopPropagation();
                    setShowPending((value) => !value);
                  }}
                >
                  {showPending ? "Sakrij" : "Prikaži"}
                </button>
              </div>
              {showPending ? (
                <div className={styles.pendingList}>
                  {pendingAppointments.map((appointment) => {
                    const owners = getOwners(appointment);
                    return (
                      <button
                        type="button"
                        key={appointment.id}
                        className={`${styles.pendingItem} ${isJointAppointment(appointment) ? styles.joint : ""}`}
                        style={{
                          "--pending-color": owners[0]?.color ?? appointment.createdByColor,
                          ...appointmentJointStyle(appointment),
                        }}
                        onClick={() => openEdit(appointment)}
                        title={
                          isJointAppointment(appointment)
                            ? `Zajednički termin na čekanju: ${ownerNamesLabel(appointment)}`
                            : undefined
                        }
                      >
                        <strong>{appointment.title}</strong>
                        {appointment.notes ? (
                          <span className={styles.pendingNotes}>
                            {appointment.notes}
                          </span>
                        ) : null}
                        <small>
                          {isJointAppointment(appointment)
                            ? `Zajednički: ${ownerNamesLabel(appointment)}`
                            : `Dodao/la: ${appointment.createdByName}`}
                        </small>
                        <OwnerBadges appointment={appointment} />
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
          {loading ? (
            <div className={styles.notice}>Učitavanje...</div>
          ) : isMobile && mobileView === "day" ? (
            mobileDayViewContent
          ) : (
            monthGridContent
          )}
          <div className={styles.createActions}>
            <div className={styles.mobileCreateMenu} ref={createMenuRef}>
              <div
                className={`${styles.mobileCreateOptions} ${showCreateMenu ? styles.mobileCreateOptionsOpen : ""}`}
                role="menu"
                aria-hidden={!showCreateMenu}
              >
                <button
                  type="button"
                  className={`${styles.createButton} ${styles.mobileCreateOption}`}
                  tabIndex={showCreateMenu ? 0 : -1}
                  onClick={() => {
                    setShowCreateMenu(false);
                    openCreate();
                  }}
                >
                  Novi termin
                </button>
                <button
                  type="button"
                  className={`${styles.secondaryCreateButton} ${styles.mobileCreateOption}`}
                  tabIndex={showCreateMenu ? 0 : -1}
                  onClick={() => {
                    setShowCreateMenu(false);
                    openCreatePending();
                  }}
                >
                  Novi termin na čekanju
                </button>
              </div>
              <button
                type="button"
                className={`${styles.mobileCreateTrigger} ${showCreateMenu ? styles.mobileCreateTriggerOpen : ""}`}
                aria-label={
                  showCreateMenu
                    ? "Zatvori izbornik za dodavanje termina"
                    : "Dodaj termin"
                }
                aria-expanded={showCreateMenu}
                onClick={() => setShowCreateMenu((value) => !value)}
              >
                <span
                  className={styles.mobileCreateTriggerIcon}
                  aria-hidden="true"
                />
              </button>
            </div>
            <button
              type="button"
              className={styles.createButton}
              onClick={() => openCreate()}
            >
              Novi termin
            </button>
            <button
              type="button"
              className={styles.secondaryCreateButton}
              onClick={openCreatePending}
            >
              Novi termin na čekanju
            </button>
          </div>
        </div>
      </main>
      {form ? (
        <div className={styles.overlay}>
          <form
            className={styles.modal}
            onSubmit={
              form.readOnly ? (event) => event.preventDefault() : submit
            }
          >
            <div className={styles.modalHeader}>
              <h2>
                {!form.id
                  ? "Novi termin"
                  : form.readOnly
                    ? `Termin – ${form.createdByName}`
                    : form.isPending
                      ? "Dovrši termin (na čekanju)"
                      : "Uredi termin"}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setForm(null);
                  setConfirmingDelete(false);
                  setError("");
                }}
                aria-label="Zatvori"
              >
                ×
              </button>
            </div>
            {error ? (
              <div className={styles.error} role="alert">
                {error}
              </div>
            ) : null}
            {!error && appointmentFormWarning ? (
              <div className={styles.error} role="alert">
                {appointmentFormWarning}
              </div>
            ) : null}
            <label>
              Naslov
              <input
                required
                maxLength="200"
                value={form.title}
                readOnly={form.readOnly}
                disabled={form.readOnly}
                onChange={(event) =>
                  setForm({ ...form, title: event.target.value })
                }
              />
            </label>
            {!form.id && form.isPending ? null : (
              <>
                <div className={styles.formRow}>
                  <label>
                    <span>Datum početka</span>
                    <input
                      type="date"
                      lang="hr-HR"
                      value={form.date}
                      readOnly={form.readOnly}
                      disabled={form.readOnly}
                      onChange={(event) =>
                        setForm({ ...form, date: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    <span>Vrijeme početka</span>
                    <input
                      type="time"
                      lang="hr-HR"
                      step="60"
                      value={form.startTime}
                      readOnly={form.readOnly}
                      disabled={form.readOnly}
                      onChange={(event) =>
                        setForm({ ...form, startTime: event.target.value })
                      }
                    />
                  </label>
                </div>
                <div className={styles.formRow}>
                  <label>
                    <span>
                      Datum završetka{" "}
                      <span className={styles.optional}>(opcionalno)</span>
                    </span>
                    <input
                      type="date"
                      lang="hr-HR"
                      min={form.date}
                      value={form.repeatEndDate}
                      readOnly={form.readOnly}
                      disabled={form.readOnly}
                      onChange={(event) =>
                        setForm({ ...form, repeatEndDate: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    <span>
                      Vrijeme završetka{" "}
                      <span className={styles.optional}>(opcionalno)</span>
                    </span>
                    <input
                      type="time"
                      lang="hr-HR"
                      step="60"
                      value={form.endTime}
                      readOnly={form.readOnly}
                      disabled={form.readOnly}
                      onChange={(event) =>
                        setForm({ ...form, endTime: event.target.value })
                      }
                    />
                  </label>
                </div>
              </>
            )}
            <label>
              Bilješke
              <textarea
                maxLength="2000"
                rows="4"
                value={form.notes}
                readOnly={form.readOnly}
                disabled={form.readOnly}
                onChange={(event) =>
                  setForm({ ...form, notes: event.target.value })
                }
              />
            </label>
            <div className={styles.modalActions}>
              {form.canDelete ? (
                <button
                  type="button"
                  className={styles.deleteButton}
                  onClick={() => setConfirmingDelete(true)}
                  disabled={saving}
                >
                  Obriši
                </button>
              ) : null}
              {form.id && isAdminOrOwner(currentUser) ? (
                <button
                  type="button"
                  className={styles.transferButton}
                  onClick={openOwnerTransfer}
                  disabled={saving}
                >
                  Uredi vlasnike
                </button>
              ) : null}
              {form.id && !form.isPending && !form.readOnly ? (
                <button
                  type="button"
                  className={styles.transferButton}
                  onClick={resetToPending}
                  disabled={saving}
                >
                  Vrati na čekanje
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setForm(null);
                  setConfirmingDelete(false);
                  setError("");
                }}
              >
                {form.readOnly ? "Zatvori" : "Odustani"}
              </button>
              {form.readOnly ? null : (
                <button type="submit" disabled={saving || Boolean(appointmentFormWarning)}>
                  {saving ? "Spremanje..." : "Spremi"}
                </button>
              )}
            </div>
          </form>
        </div>
      ) : null}
      {confirmingDelete ? (
        <div
          className="modal-overlay"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !saving)
              setConfirmingDelete(false);
          }}
        >
          <div
            className="modal"
            role="alertdialog"
            aria-modal="true"
            aria-label="Potvrda brisanja termina"
            style={{ maxWidth: "420px" }}
          >
            <div className="modal-header">
              <h3>Obrisati termin?</h3>
              <button
                type="button"
                className="modal-close"
                onClick={() => setConfirmingDelete(false)}
                aria-label="Zatvori"
                disabled={saving}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <p>Ova radnja se ne može poništiti.</p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="modal-secondary"
                onClick={() => setConfirmingDelete(false)}
                disabled={saving}
              >
                Odustani
              </button>
              <button
                type="button"
                className="modal-danger"
                onClick={remove}
                disabled={saving}
              >
                {saving ? "Brisanje..." : "Obriši"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {ownerTransfer ? (
        <div className={styles.transferOverlay} role="presentation">
          <div
            className={styles.transferDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="transfer-owner-title"
          >
            <div className={styles.transferHeader}>
              <h2 id="transfer-owner-title">Vlasnici termina</h2>
              <button
                type="button"
                className={styles.transferClose}
                onClick={() => setOwnerTransfer(null)}
                aria-label="Zatvori"
                disabled={savingOwnerTransfer}
              >
                ×
              </button>
            </div>
            <p className={styles.transferDescription}>
              Odaberite jednog ili više Ownera ili Workera koji dijele ovaj
              termin: <strong>{ownerTransfer.title}</strong>
            </p>
            {loadingOwnerTransfer ? (
              <div className={styles.notice}>Učitavanje korisnika...</div>
            ) : (
              <div
                className={styles.ownerList}
                role="group"
                aria-label="Vlasnici termina"
              >
                {ownerTransfer.candidates.map((candidate) => (
                  <label key={candidate.id} className={styles.ownerOption}>
                    <input
                      type="checkbox"
                      name="appointment-owner"
                      value={candidate.id}
                      checked={ownerTransfer.ownerUserIds.includes(
                        String(candidate.id),
                      )}
                      onChange={() => toggleOwnerCandidate(candidate.id)}
                      disabled={savingOwnerTransfer}
                    />
                    <span>
                      <span
                        className={styles.ownerColorDot}
                        style={{ backgroundColor: candidate.color }}
                        aria-hidden="true"
                      />
                      {candidate.firstName} {candidate.lastName}
                    </span>
                    <small>{candidate.role}</small>
                  </label>
                ))}
                {ownerTransfer.candidates.length === 0 ? (
                  <div className={styles.notice}>
                    Nema dostupnih Ownera ili Workera.
                  </div>
                ) : null}
              </div>
            )}
            <div className={styles.transferActions}>
              <button
                type="button"
                onClick={() => setOwnerTransfer(null)}
                disabled={savingOwnerTransfer}
              >
                Odustani
              </button>
              <button
                type="button"
                onClick={confirmOwnerTransfer}
                disabled={
                  loadingOwnerTransfer ||
                  savingOwnerTransfer ||
                  !ownerTransfer.ownerUserIds?.length
                }
              >
                {savingOwnerTransfer ? "Spremanje..." : "Potvrdi promjenu"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
