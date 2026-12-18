using Quintus.Common;
using Quintus.Model.Entities;
using Quintus.Repository.Common;
using Quintus.Service.Common;

namespace Quintus.Service
{
    public class AppointmentService : IAppointmentService
    {
        private readonly IAppointmentRepository _appointmentRepository;
        private readonly IAuthService _authService;
        private readonly IUserRepository _userRepository;
        private readonly IPushNotificationService _pushNotificationService;

        public AppointmentService(IAppointmentRepository appointmentRepository, IAuthService authService, IUserRepository userRepository, IPushNotificationService pushNotificationService)
        {
            _appointmentRepository = appointmentRepository;
            _authService = authService;
            _userRepository = userRepository;
            _pushNotificationService = pushNotificationService;
        }

        public async Task<List<AppointmentResponse>> GetByRangeAsync(DateTime weekStart, DateTime weekEnd)
        {
            return (await _appointmentRepository.GetByRangeAsync(weekStart.ToUniversalTime(), weekEnd.ToUniversalTime()))
                .Select(ToResponse)
                .ToList();
        }

        public async Task<List<AppointmentResponse>> GetPendingAsync()
        {
            return (await _appointmentRepository.GetPendingAsync())
                .Select(ToResponse)
                .ToList();
        }

            public async Task<AppointmentResponse?> GetByIdAsync(Guid appointmentId)
            {
                var appointment = await _appointmentRepository.GetByIdAsync(appointmentId);
                return appointment == null ? null : ToResponse(appointment);
            }

        public async Task<AppointmentResponse?> CreateAsync(AppointmentRequest request)
        {
            var currentUser = await _authService.GetCurrentUserAsync();
            if (currentUser?.Id == null)
                throw new UnauthorizedAccessException("Korisnik nije prijavljen.");

            var appointment = new Appointment
            {
                Id = Guid.NewGuid(),
                Title = request.Title.Trim(),
                StartAt = request.StartAt?.ToUniversalTime(),
                EndAt = request.EndAt?.ToUniversalTime(),
                RepeatUntil = request.RepeatUntil?.ToUniversalTime(),
                Notes = string.IsNullOrWhiteSpace(request.Notes) ? null : request.Notes.Trim(),
                CreatedByUserId = currentUser.Id.Value,
                Owners = new List<AppointmentOwner>
                {
                    new() { UserId = currentUser.Id.Value, AssignedAt = DateTime.UtcNow }
                }
            };

            var savedAppointment = await _appointmentRepository.AddAsync(appointment);
            await _pushNotificationService.EnqueueAppointmentChangeAsync(
                PushNotificationEventType.AppointmentCreated,
                currentUser.Id.Value,
                savedAppointment);
            var appointmentWithCreator = await _appointmentRepository.GetByIdAsync(savedAppointment.Id);
            return appointmentWithCreator == null ? null : ToResponse(appointmentWithCreator);
        }

        public async Task<AppointmentResponse?> UpdateAsync(Guid appointmentId, AppointmentRequest request)
        {
            var appointment = await _appointmentRepository.GetByIdAsync(appointmentId);
            if (appointment == null)
                return null;

            var currentUser = await _authService.GetCurrentUserAsync();
            if (currentUser?.Id == null)
                throw new UnauthorizedAccessException("Korisnik nije prijavljen.");

            var wasPending = appointment.StartAt == null;
            var isAdminOrOwner = string.Equals(currentUser.Role?.Name, "Admin", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(currentUser.Role?.Name, "Owner", StringComparison.OrdinalIgnoreCase);
            var isOwner = appointment.Owners.Any(owner => owner.UserId == currentUser.Id.Value) ||
                appointment.CreatedByUserId == currentUser.Id.Value;
            if (!wasPending && !isAdminOrOwner && !isOwner)
                throw new UnauthorizedAccessException("Samo vlasnik može uređivati termin.");
            if (wasPending && !request.StartAt.HasValue)
                throw new ArgumentException("Za dovršetak termina potrebno je unijeti datum i vrijeme početka.");

            var title = request.Title.Trim();
            var startAt = request.StartAt?.ToUniversalTime();
            var endAt = request.EndAt?.ToUniversalTime();
            var repeatUntil = request.RepeatUntil?.ToUniversalTime();
            var notes = string.IsNullOrWhiteSpace(request.Notes) ? null : request.Notes.Trim();
            if (appointment.Title == title && appointment.StartAt == startAt && appointment.EndAt == endAt &&
                appointment.RepeatUntil == repeatUntil && appointment.Notes == notes)
                return ToResponse(appointment);

            appointment.Title = title;
            appointment.StartAt = startAt;
            appointment.EndAt = endAt;
            appointment.RepeatUntil = repeatUntil;
            appointment.Notes = notes;

            var updated = await _appointmentRepository.UpdateAsync(appointment);
            if (!updated)
                return null;

            // Completing a pending appointment makes the completing user a co-owner.
            if (wasPending && startAt.HasValue)
                await _appointmentRepository.AddOwnerAsync(appointmentId, currentUser.Id.Value);

            await _pushNotificationService.EnqueueAppointmentChangeAsync(
                PushNotificationEventType.AppointmentUpdated,
                currentUser.Id.Value,
                appointment);
            var updatedAppointment = await _appointmentRepository.GetByIdAsync(appointmentId);
            return updatedAppointment == null ? null : ToResponse(updatedAppointment);
        }

        public async Task<bool> SetOwnersAsync(Guid appointmentId, List<Guid> ownerUserIds)
        {
            var appointment = await _appointmentRepository.GetByIdAsync(appointmentId);
            if (appointment == null)
                return false;

            var distinctOwnerIds = ownerUserIds.Distinct().ToList();
            if (distinctOwnerIds.Count == 0)
                throw new ArgumentException("Termin mora imati barem jednog vlasnika.");

            foreach (var ownerUserId in distinctOwnerIds)
            {
                var owner = await _userRepository.GetUserByIdAsync(ownerUserId);
                var roleName = owner?.Role?.Name;
                if (!string.Equals(roleName, "Owner", StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(roleName, "Worker", StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException("Vlasnik termina mora biti Owner ili Worker korisnik.");
            }

            await _appointmentRepository.SetOwnersAsync(appointmentId, distinctOwnerIds);
            return true;
        }

        public async Task<bool> DeleteAsync(Guid appointmentId)
        {
            var appointment = await _appointmentRepository.GetByIdAsync(appointmentId);
            if (appointment == null)
                return false;

            var currentUser = await _authService.GetCurrentUserAsync();
            if (currentUser?.Id == null)
                throw new UnauthorizedAccessException("Korisnik nije prijavljen.");

            var isAdmin = string.Equals(currentUser.Role?.Name, "Admin", StringComparison.OrdinalIgnoreCase);
            var isAdminOrOwner = isAdmin || string.Equals(currentUser.Role?.Name, "Owner", StringComparison.OrdinalIgnoreCase);
            var isPending = appointment.StartAt == null;
            var isOwner = appointment.Owners.Any(owner => owner.UserId == currentUser.Id.Value) ||
                appointment.CreatedByUserId == currentUser.Id.Value;
            if (!isPending && !isAdminOrOwner && !isOwner)
                throw new UnauthorizedAccessException("Samo vlasnik, Owner ili Admin može obrisati termin.");

            var deleted = await _appointmentRepository.DeleteAsync(appointment);
            if (deleted)
            {
                await _pushNotificationService.EnqueueAppointmentChangeAsync(
                    PushNotificationEventType.AppointmentDeleted,
                    currentUser.Id.Value,
                    appointment);
            }

            return deleted;
        }

        private static AppointmentResponse ToResponse(Appointment appointment)
        {
            var creator = appointment.CreatedByUser;

            return new AppointmentResponse
            {
                Id = appointment.Id,
                Title = appointment.Title,
                StartAt = appointment.StartAt,
                EndAt = appointment.EndAt,
                RepeatUntil = appointment.RepeatUntil,
                Notes = appointment.Notes,
                CreatedByUserId = appointment.CreatedByUserId,
                CreatedByName = creator == null
                    ? "Nepoznati korisnik"
                    : $"{creator.FirstName} {creator.LastName}".Trim(),
                CreatedByColor = creator == null || string.IsNullOrWhiteSpace(creator.Color)
                    ? "#91120c"
                    : creator.Color,
                Owners = appointment.Owners
                    .OrderBy(owner => owner.AssignedAt)
                    .Select(owner => new AppointmentOwnerResponse
                    {
                        UserId = owner.UserId,
                        Name = owner.User == null
                            ? "Nepoznati korisnik"
                            : $"{owner.User.FirstName} {owner.User.LastName}".Trim(),
                        Color = owner.User == null || string.IsNullOrWhiteSpace(owner.User.Color)
                            ? "#91120c"
                            : owner.User.Color
                    })
                    .ToList(),
                CreatedAt = appointment.CreatedAt,
                UpdatedAt = appointment.UpdatedAt
            };
        }
    }
}