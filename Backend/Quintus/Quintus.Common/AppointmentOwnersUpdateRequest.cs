using System.ComponentModel.DataAnnotations;

namespace Quintus.Common
{
    public class AppointmentOwnersUpdateRequest
    {
        [Required]
        [MinLength(1)]
        public List<Guid> OwnerUserIds { get; set; } = new();
    }
}
