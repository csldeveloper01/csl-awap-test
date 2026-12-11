import uuid
from datetime import timedelta
from django.conf import settings
from django.db import models
from django.utils import timezone
from django.core.exceptions import ValidationError
import re


def normalize_college_name(name: str) -> str:
    """
    Canonical normalized string for matching and deduplication:
    lowercase, strips leading/trailing spaces, collapses multiple whitespaces,
    removes punctuation marks, strips dots in abbreviations.
    """
    if not name:
        return ""
    # Strip dots (P.S.G. -> PSG)
    cleaned = str(name).replace(".", "")
    cleaned = re.sub(r"[^\w\s]", " ", cleaned.lower())
    return " ".join(cleaned.split())


def normalize_hex_color(value: str) -> str:
    """Validate and normalize a 6-digit hex color string (#RRGGBB)."""
    raw = str(value or "").strip()
    if not raw.startswith("#"):
        raw = f"#{raw}"
    if not re.match(r"^#[0-9A-Fa-f]{6}$", raw):
        raise ValidationError("Must be a valid 6-digit hex color (e.g. #1E293B).")
    return raw.upper()


def default_export_score_thresholds():
    """Default XLSX score percentage color bands for global export formatting."""
    return [
        {"min": 80.0, "max": 100.0, "color": "#D4EDDA", "label": "Distinction"},
        {"min": 60.0, "max": 79.99, "color": "#FFF3CD", "label": "First Class"},
        {"min": 40.0, "max": 59.99, "color": "#FFE5D0", "label": "Pass"},
        {"min": 0.0, "max": 39.99, "color": "#F8D7DA", "label": "Fail / Action Required"},
    ]


class AssessmentSection(models.Model):
    """
    Reusable library of assessment sections (e.g. Aptitude, Coding Fundamentals, Reasoning, etc.)
    available platform-wide and persistently selectable across multiple assessments.
    """
    name = models.CharField(max_length=100, unique=True, help_text="Section display name, e.g. Aptitude, Coding Fundamentals")
    code = models.CharField(max_length=50, unique=True, db_index=True, help_text="Unique uppercase code, e.g. APTITUDE, CODING")
    description = models.TextField(blank=True, default="", help_text="Description of this section's subject matter")
    is_active = models.BooleanField(default=True, db_index=True)
    order = models.PositiveIntegerField(default=1, help_text="Default ordering for display")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["order", "name"]
        indexes = [
            models.Index(fields=["code"]),
            models.Index(fields=["is_active", "order"]),
        ]

    def clean(self):
        if self.name:
            self.name = self.name.strip()
        if not self.code and self.name:
            import re
            self.code = re.sub(r"[^A-Z0-9_]", "_", self.name.upper()).strip("_")[:50]
        elif self.code:
            self.code = self.code.strip().upper()

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.code})"


class QuestionBank(models.Model):
    class SectionType(models.TextChoices):
        APTITUDE = "APTITUDE", "Aptitude"
        CODING = "CODING", "Coding Fundamentals"

    class Difficulty(models.TextChoices):
        EASY = "EASY", "Easy"
        MEDIUM = "MEDIUM", "Medium"
        HARD = "HARD", "Hard"

    prompt = models.TextField(help_text="MCQ question text or problem statement")
    section = models.ForeignKey(
        AssessmentSection,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="questions",
        help_text="Associated reusable section",
    )
    section_type = models.CharField(max_length=50, db_index=True, help_text="Section code / identifier")
    category = models.CharField(max_length=100, blank=True, default="", db_index=True, help_text="Optional legacy classification")
    difficulty = models.CharField(max_length=20, choices=Difficulty.choices, default=Difficulty.MEDIUM, db_index=True)
    assessment_type = models.CharField(
        max_length=50,
        blank=True,
        default="INITIAL_DIAGNOSTIC",
        db_index=True,
        help_text="e.g. INITIAL_DIAGNOSTIC, TECHNICAL_MOCK, PLACEMENT_DRIVE",
    )
    
    # MCQ Options
    option_a = models.TextField()
    option_b = models.TextField()
    option_c = models.TextField()
    option_d = models.TextField()
    
    # Correct Answer (Never exposed to student APIs)
    correct_option = models.CharField(
        max_length=1,
        choices=[("A", "Option A"), ("B", "Option B"), ("C", "Option C"), ("D", "Option D")],
        help_text="The single correct option key (A, B, C, or D)",
    )
    explanation = models.TextField(blank=True, default="", help_text="Optional explanation for admin review")
    marks = models.PositiveIntegerField(default=1, help_text="Default marks awarded for this question")
    is_archived = models.BooleanField(default=False, db_index=True, help_text="Soft-archived from active selection pools")
    is_global = models.BooleanField(default=True, db_index=True, help_text="Whether question appears in central Global Question Bank")
    
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["section_type", "difficulty", "id"]
        indexes = [
            models.Index(fields=["section_type", "is_active"]),
            models.Index(fields=["section_type", "difficulty", "is_active"]),
            models.Index(fields=["section", "is_active"]),
            models.Index(fields=["section", "difficulty", "is_active"]),
            models.Index(fields=["is_global", "is_active"]),
        ]

    @property
    def can_be_deleted(self) -> bool:
        """Safe dependency rule: cannot be deleted if referenced in historical attempts."""
        if hasattr(self, "_prefetched_objects_cache") and "attempt_snapshots" in self._prefetched_objects_cache:
            return len(self.attempt_snapshots.all()) == 0
        return not self.attempt_snapshots.exists()

    def __str__(self):
        return f"[{self.section_type}] ({self.difficulty}): {self.prompt[:60]}"

class QuestionPool(models.Model):
    """
    Independent reusable collection of questions, decoupled from specific assessments.
    Strictly typed as MCQ or CODING to prevent mixed-format contamination.
    """
    class QuestionType(models.TextChoices):
        MCQ = "MCQ", "MCQ Question Pool"
        CODING = "CODING", "Coding Question Pool"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=150, unique=True, help_text="Pool name, e.g. Core Aptitude 2026")
    code = models.CharField(max_length=50, unique=True, db_index=True, help_text="Unique uppercase code, e.g. POOL_APT_2026")
    question_type = models.CharField(
        max_length=10,
        choices=QuestionType.choices,
        null=True,
        blank=True,
        db_index=True,
        help_text="Authoritative pool question format: MCQ or CODING (null only for unclassified/mixed legacy pools)",
    )
    description = models.TextField(blank=True, default="", help_text="Description of pool contents/purpose")
    category = models.CharField(max_length=100, blank=True, default="", db_index=True, help_text="Category tag, e.g. Aptitude, Technical")
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        indexes = [
            models.Index(fields=["code"]),
            models.Index(fields=["question_type", "is_active"]),
            models.Index(fields=["category", "is_active"]),
        ]

    def clean(self):
        if self.name:
            self.name = self.name.strip()
        if not self.code and self.name:
            self.code = re.sub(r"[^A-Z0-9_]", "_", self.name.upper()).strip("_")[:50]
        elif self.code:
            self.code = self.code.strip().upper()

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.code})"


class QuestionPoolItem(models.Model):
    """
    Join table linking QuestionBank items to QuestionPools with ordering.
    """
    pool = models.ForeignKey(QuestionPool, on_delete=models.CASCADE, related_name="items")
    question = models.ForeignKey("QuestionBank", on_delete=models.CASCADE, related_name="pool_items")
    order = models.PositiveIntegerField(default=0)
    added_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["pool", "order", "id"]
        constraints = [
            models.UniqueConstraint(fields=["pool", "question"], name="uniq_pool_question"),
        ]

    def __str__(self):
        return f"{self.pool.code} -> Q{self.question_id}"



class AssessmentConfig(models.Model):
    title = models.CharField(max_length=200, default="CSL Initial Assessment")
    description = models.TextField(blank=True, default="CSL 50-mark balanced diagnostic assessment.")
    duration_minutes = models.PositiveIntegerField(default=60, help_text="Duration in minutes (e.g. 60)")
    total_marks = models.PositiveIntegerField(default=50)
    aptitude_count = models.PositiveIntegerField(default=25, help_text="Required aptitude questions")
    coding_count = models.PositiveIntegerField(default=25, help_text="Required coding questions")
    max_attempts = models.PositiveIntegerField(default=1, help_text="Default 1 attempt per student")
    
    # Integrity monitoring thresholds
    max_tab_switches_warning = models.PositiveIntegerField(
        default=2,
        help_text="Permitted tab-switch warnings (default 2; 3rd switch triggers auto-submission)",
    )
    auto_submit_on_tab_limit = models.BooleanField(
        default=True,
        help_text="Automatically submit and flag attempt when tab switch limit is exceeded",
    )
    proctoring_auto_submit_enabled = models.BooleanField(
        default=True,
        help_text="Enable policy-based auto-submission when proctoring or DevTools limits are exceeded",
    )
    max_camera_violations = models.PositiveIntegerField(
        default=3,
        help_text="Permitted camera/face anomalies before auto-submission",
    )
    max_face_absence_seconds = models.PositiveIntegerField(
        default=15,
        help_text="Continuous face absence duration (seconds) treated as a camera violation",
    )
    multiple_face_threshold = models.PositiveIntegerField(
        default=2,
        help_text="Permitted multiple-face detections before auto-submission",
    )
    max_devtools_incidents = models.PositiveIntegerField(
        default=1,
        help_text="Permitted confirmed DevTools detections before auto-submission (1 = two-strike policy)",
    )
    screen_share_policy = models.CharField(
        max_length=20,
        choices=[("WARN", "Warn Only"), ("REQUIRED", "Require Screen Share"), ("AUTO_SUBMIT", "Auto-Submit on Stop")],
        default="WARN",
    )

    # Global XLSX Export Formatting Appearance Settings
    export_header_bg_color = models.CharField(
        max_length=7,
        default="#1E293B",
        help_text="Hex fill color for XLSX export header row",
    )
    export_header_text_color = models.CharField(
        max_length=7,
        default="#FFFFFF",
        help_text="Hex font color for XLSX export header row",
    )
    export_alt_row_color = models.CharField(
        max_length=7,
        default="#F8FAFC",
        help_text="Hex fill color for alternating rows in XLSX export",
    )
    enable_alt_row_styling = models.BooleanField(
        default=True,
        help_text="Apply alternating row shading in generated XLSX exports",
    )
    enable_advanced_animations = models.BooleanField(
        default=True,
        help_text="Enable circular theme ripple transitions, shimmer skeletons, and UI micro-animations",
    )
    export_score_thresholds = models.JSONField(
        default=default_export_score_thresholds,
        blank=True,
        help_text="Score percentage highlight bands for XLSX exports",
    )
    
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Assessment Configuration"
        verbose_name_plural = "Assessment Configurations"

    def clean(self):
        errors = {}
        if self.duration_minutes < 1:
            errors["duration_minutes"] = "Duration must be at least 1 minute."
        if self.aptitude_count and self.coding_count and self.total_marks != (self.aptitude_count + self.coding_count):
            errors["total_marks"] = (
                f"Total marks ({self.total_marks}) must equal aptitude ({self.aptitude_count}) + coding ({self.coding_count})."
            )
        if self.max_attempts < 1:
            errors["max_attempts"] = "Max attempts must be at least 1."
        if self.max_tab_switches_warning < 1:
            errors["max_tab_switches_warning"] = "Tab switch limit must be at least 1."

        for color_field in ("export_header_bg_color", "export_header_text_color", "export_alt_row_color"):
            try:
                setattr(self, color_field, normalize_hex_color(getattr(self, color_field)))
            except ValidationError as exc:
                errors[color_field] = exc.message if hasattr(exc, "message") else str(exc)

        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.title} ({self.duration_minutes} mins, {self.total_marks} marks)"


def normalize_hierarchy_name(name: str) -> str:
    """Case- and whitespace-insensitive canonical key for Department / Section deduplication."""
    if not name:
        return ""
    return " ".join(str(name).strip().lower().split())


class College(models.Model):
    """
    Managed institutional record. Candidates and assessments belong to or are assigned to colleges.
    """
    name = models.CharField(max_length=200, help_text="Official college / institution name")
    code = models.CharField(max_length=50, unique=True, db_index=True, help_text="Unique institutional code (e.g. CIT, RATHINAM)")
    address = models.TextField(blank=True, default="", help_text="Campus address")
    location = models.CharField(max_length=150, blank=True, default="", help_text="City, State, or Region")
    contact_email = models.EmailField(blank=True, default="", help_text="Official institutional contact email")
    contact_phone = models.CharField(max_length=30, blank=True, default="", help_text="Contact phone number")
    admin_contact_name = models.CharField(max_length=150, blank=True, default="", help_text="TPO or faculty representative name")
    district = models.CharField(max_length=100, blank=True, default="", db_index=True, help_text="District, e.g. Coimbatore, Chennai")
    city = models.CharField(max_length=100, blank=True, default="", help_text="City or Town")
    institution_type = models.CharField(max_length=50, blank=True, default="ENGINEERING", help_text="e.g. ENGINEERING, ARTS_SCIENCE, POLYTECHNIC, UNIVERSITY")
    affiliation = models.CharField(max_length=150, blank=True, default="", help_text="Affiliated university or body, e.g. Anna University")
    website = models.URLField(max_length=255, blank=True, default="", help_text="Official institutional website")
    normalized_name = models.CharField(max_length=200, blank=True, default="", db_index=True, help_text="Canonical normalized name for deduplication")
    aliases = models.JSONField(blank=True, default=list, help_text="List of alternate names or abbreviations")
    is_verified = models.BooleanField(default=True, db_index=True, help_text="Verified institutional record vs student/provisional entry")
    is_active = models.BooleanField(default=True, db_index=True, help_text="Active or deactivated status")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        indexes = [
            models.Index(fields=["code"]),
            models.Index(fields=["is_active", "name"]),
            models.Index(fields=["normalized_name"]),
            models.Index(fields=["is_verified", "is_active"]),
        ]

    def clean(self):
        if self.name:
            self.name = self.name.strip()
            self.normalized_name = normalize_college_name(self.name)
        if self.code:
            self.code = self.code.strip().upper()

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.code})"


class Department(models.Model):
    """
    Academic department / programme belonging to a specific College.
    """
    college = models.ForeignKey(
        College,
        on_delete=models.CASCADE,
        related_name="departments",
    )
    name = models.CharField(max_length=150, help_text="Department / Course name (e.g. Computer Science)")
    code = models.CharField(max_length=50, blank=True, default="", help_text="Optional short code (e.g. CSE)")
    normalized_name = models.CharField(max_length=150, blank=True, default="", db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["college", "normalized_name"],
                name="uniq_department_per_college_normalized",
            ),
        ]
        indexes = [
            models.Index(fields=["college", "is_active", "name"]),
        ]

    def clean(self):
        if self.name:
            self.name = " ".join(self.name.strip().split())
            self.normalized_name = normalize_hierarchy_name(self.name)
        if not self.name:
            raise ValidationError({"name": "Department name cannot be empty."})
        if self.code:
            self.code = self.code.strip().upper()

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.college.code if self.college_id else '?'} — {self.name}"


class CollegeSection(models.Model):
    """
    Class section / batch within an academic Department (e.g. A, B, C).
    """
    department = models.ForeignKey(
        Department,
        on_delete=models.CASCADE,
        related_name="sections",
    )
    name = models.CharField(max_length=80, help_text="Section name (e.g. A, B, Batch-1)")
    normalized_name = models.CharField(max_length=80, blank=True, default="", db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["department", "normalized_name"],
                name="uniq_section_per_department_normalized",
            ),
        ]
        indexes = [
            models.Index(fields=["department", "is_active", "name"]),
        ]

    def clean(self):
        if self.name:
            self.name = " ".join(self.name.strip().split())
            self.normalized_name = normalize_hierarchy_name(self.name)
        if not self.name:
            raise ValidationError({"name": "Section name cannot be empty."})

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.department.name if self.department_id else '?'} — {self.name}"


class Assessment(models.Model):
    """
    Independent assessment entity with self-contained configuration, eligible colleges,
    and server-enforced lifecycle states (DRAFT -> READY -> SCHEDULED -> OPEN -> CLOSED -> ARCHIVED).
    """
    class Status(models.TextChoices):
        DRAFT = "DRAFT", "Draft"
        READY = "READY", "Ready"
        SCHEDULED = "SCHEDULED", "Scheduled"
        OPEN = "OPEN", "Open"
        CLOSED = "CLOSED", "Closed"
        ARCHIVED = "ARCHIVED", "Archived"

    class DeliveryMode(models.TextChoices):
        MCQ = "MCQ", "Multiple Choice (MCQ)"
        CODING = "CODING", "Coding Assessment (Monaco Playground)"
        PDF_CODING = "PDF_CODING", "PDF Assessment Mode"

    class Visibility(models.TextChoices):
        PUBLIC = "PUBLIC", "Public (Open Registration)"
        INVITE_ONLY = "INVITE_ONLY", "Invite Only"

    class ClosePolicy(models.TextChoices):
        ALLOW_FINISH = "ALLOW_FINISH", "Allow In-Progress Attempts to Finish"
        STRICT_CUTOFF = "STRICT_CUTOFF", "Strict Cutoff (Terminate Active Attempts)"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    code = models.CharField(max_length=50, unique=True, db_index=True, help_text="Unique assessment code (e.g. CSL-DIAG-01)")
    title = models.CharField(max_length=200, help_text="Assessment display title")
    description = models.TextField(blank=True, default="", help_text="Instructions and description for candidates")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT, db_index=True)
    assessment_type = models.CharField(
        max_length=50,
        default="INITIAL_DIAGNOSTIC",
        db_index=True,
        help_text="Classification of assessment type (e.g. INITIAL_DIAGNOSTIC, TECHNICAL_MOCK)",
    )
    delivery_mode = models.CharField(
        max_length=20,
        choices=DeliveryMode.choices,
        default=DeliveryMode.MCQ,
        db_index=True,
        help_text="Assessment delivery mode: MCQ or PDF_CODING",
    )
    visibility = models.CharField(
        max_length=20,
        choices=Visibility.choices,
        default=Visibility.PUBLIC,
        db_index=True,
        help_text="Registration visibility: PUBLIC or INVITE_ONLY",
    )
    access_code = models.CharField(
        max_length=32,
        blank=True,
        null=True,
        db_index=True,
        help_text="Optional invite access code for candidates",
    )

    # Independent configuration parameters
    duration_minutes = models.PositiveIntegerField(default=60, help_text="Duration in minutes per attempt")
    question_marks = models.JSONField(default=dict, blank=True, help_text="Assessment-specific per-question marks map {question_id: marks}")
    total_marks = models.PositiveIntegerField(default=50, help_text="Total marks obtainable")
    aptitude_count = models.PositiveIntegerField(default=25, help_text="Number of aptitude questions to sample")
    coding_count = models.PositiveIntegerField(default=25, help_text="Number of coding questions to sample")
    max_attempts = models.PositiveIntegerField(default=1, help_text="Maximum allowed attempts per candidate")

    # Passing criteria & Instructions
    passing_marks = models.PositiveIntegerField(null=True, blank=True, help_text="Passing marks cutoff")
    passing_percentage = models.FloatField(null=True, blank=True, help_text="Passing percentage cutoff")
    instructions = models.TextField(blank=True, default="", help_text="Specific instructions for candidates")

    # Safe Exam Browser (SEB) Settings
    is_seb_required = models.BooleanField(
        default=False,
        db_index=True,
        help_text="Require Safe Exam Browser (SEB) for this assessment",
    )
    seb_browser_exam_key = models.CharField(
        max_length=128,
        blank=True,
        default="",
        help_text="Expected Browser Exam Key (BEK) for SEB validation",
    )
    seb_config_key = models.CharField(
        max_length=128,
        blank=True,
        default="",
        help_text="Expected Config Key for SEB validation",
    )

    # Proctoring thresholds
    max_tab_switches_warning = models.PositiveIntegerField(default=2, help_text="Permitted tab switch warnings (3rd switch auto-submits)")
    auto_submit_on_tab_limit = models.BooleanField(default=True, help_text="Auto-submit attempt when tab limit is breached")
    proctoring_auto_submit_enabled = models.BooleanField(default=True, help_text="Auto-submit attempt when camera/DevTools thresholds are exceeded")
    max_camera_violations = models.PositiveIntegerField(default=3, help_text="Permitted camera/face anomalies before auto-submission")
    max_face_absence_seconds = models.PositiveIntegerField(default=15, help_text="Continuous face absence duration in seconds treated as a violation")
    multiple_face_threshold = models.PositiveIntegerField(default=2, help_text="Permitted multiple-face detections before auto-submission")
    max_devtools_incidents = models.PositiveIntegerField(default=1, help_text="Permitted confirmed DevTools warnings before auto-submission (default 1 = 2nd strike auto-submits)")
    screen_share_policy = models.CharField(
        max_length=20,
        choices=[("WARN", "Warn Only"), ("REQUIRED", "Require Screen Share"), ("AUTO_SUBMIT", "Auto-Submit on Stop")],
        default="WARN",
    )

    # Candidate eligibility (independent of colleges)
    eligible_candidates = models.ManyToManyField(
        "Candidate",
        blank=True,
        related_name="directly_assigned_assessments",
        help_text="Candidates directly eligible for this assessment",
    )

    # Scheduling & Timing
    scheduled_start_time = models.DateTimeField(null=True, blank=True, help_text="Optional scheduled opening time")
    scheduled_end_time = models.DateTimeField(null=True, blank=True, help_text="Optional scheduled closing time")
    opened_at = models.DateTimeField(null=True, blank=True, help_text="Timestamp when explicitly opened")
    closed_at = models.DateTimeField(null=True, blank=True, help_text="Timestamp when closed")
    close_policy = models.CharField(max_length=20, choices=ClosePolicy.choices, default=ClosePolicy.ALLOW_FINISH)

    # Results Release Policy
    is_results_released = models.BooleanField(
        default=False,
        db_index=True,
        help_text="Whether candidates are permitted to view scores and scorecard",
    )
    results_released_at = models.DateTimeField(null=True, blank=True)
    results_released_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="released_assessments",
    )

    # College eligibility (M2M)
    eligible_colleges = models.ManyToManyField(College, blank=True, related_name="assigned_assessments")
    is_standalone = models.BooleanField(
        default=True,
        db_index=True,
        help_text="Authoritative indicator of Mode A standalone assessment vs Mode B drive-based assessment",
    )

    # Assessment-specific question pool (M2M)
    questions = models.ManyToManyField(
        QuestionBank,
        blank=True,
        related_name="assigned_assessments",
        help_text="Scoped pool of questions eligible for this assessment",
    )

    # Dynamic section allocations (through model)
    sections = models.ManyToManyField(
        AssessmentSection,
        through="AssessmentSectionAllocation",
        blank=True,
        related_name="assessments",
        help_text="Configured dynamic sections for this assessment",
    )

    # Administrative audit tracking
    created_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="created_assessments",
    )
    opened_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="opened_assessments",
    )
    closed_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="closed_assessments",
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["status"]),
            models.Index(fields=["code"]),
        ]

    def clean(self):
        if self.code:
            self.code = self.code.strip().upper()
        if self.title:
            self.title = self.title.strip()
        errors = {}
        if self.duration_minutes < 1:
            errors["duration_minutes"] = "Duration must be at least 1 minute."
        if self.max_attempts < 1:
            errors["max_attempts"] = "Max attempts must be at least 1."
        if self.total_marks < 1:
            errors["total_marks"] = "Total marks must be at least 1."

        try:
            if self.delivery_mode == self.DeliveryMode.MCQ and self.pk and self.section_allocations.exists():
                alloc_sum = sum(a.question_count * a.marks_per_question for a in self.section_allocations.all())
                if self.total_marks != alloc_sum:
                    errors["total_marks"] = f"Total marks ({self.total_marks}) must equal the sum of section allocations ({alloc_sum})."
        except Exception:
            pass

        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def is_currently_open(self):
        if self.status != self.Status.OPEN:
            return False
        now = timezone.now()
        if self.scheduled_end_time and now > self.scheduled_end_time:
            return False
        return True

    def __str__(self):
        return f"[{self.code}] {self.title} ({self.status})"


class AssessmentSectionAllocation(models.Model):
    """
    Assessment-specific configuration for a section: question quota and marks.
    Enables dynamic, reusable section composition per assessment.
    """
    assessment = models.ForeignKey(
        Assessment,
        on_delete=models.CASCADE,
        related_name="section_allocations",
    )
    section = models.ForeignKey(
        AssessmentSection,
        on_delete=models.PROTECT,
        related_name="assessment_allocations",
    )
    question_count = models.PositiveIntegerField(
        default=25,
        help_text="Number of questions to sample from this section",
    )
    marks_per_question = models.PositiveIntegerField(
        default=1,
        help_text="Marks awarded per question in this section",
    )
    order = models.PositiveIntegerField(
        default=1,
        help_text="Ordering of this section within the assessment",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["order", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["assessment", "section"],
                name="uniq_assessment_section_allocation",
            )
        ]

    def clean(self):
        errors = {}
        if self.question_count < 1:
            errors["question_count"] = "Question count must be at least 1."
        if self.marks_per_question < 1:
            errors["marks_per_question"] = "Marks per question must be at least 1."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.assessment.code} - {self.section.name}: {self.question_count} Qs"

class AssessmentPoolSource(models.Model):
    """
    Through model specifying which reusable question pools feed into this assessment.
    """
    assessment = models.ForeignKey(Assessment, on_delete=models.CASCADE, related_name="pool_sources")
    pool = models.ForeignKey(QuestionPool, on_delete=models.PROTECT, related_name="assessment_sources")
    section = models.ForeignKey(AssessmentSection, null=True, blank=True, on_delete=models.PROTECT, related_name="assessment_pool_sources")
    question_count = models.PositiveIntegerField(default=0, help_text="Number of questions to pick (0 = all pool questions)")
    randomize = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["assessment", "pool"]
        constraints = [
            models.UniqueConstraint(fields=["assessment", "pool", "section"], name="uniq_assessment_pool_section"),
        ]

    def __str__(self):
        return f"{self.assessment.code} from {self.pool.code}"


class AssessmentPoolSectionMapping(models.Model):
    """
    Assessment-scoped mapping from a canonical QuestionPool source section group
    to a target AssessmentSectionAllocation within the assessment.
    Preserves QuestionBank.section globally while enabling flexible multi-group
    or multi-pool composition per assessment.
    """
    assessment = models.ForeignKey(Assessment, on_delete=models.CASCADE, related_name="pool_section_mappings")
    pool_source = models.ForeignKey(AssessmentPoolSource, on_delete=models.CASCADE, related_name="section_mappings")
    source_section = models.ForeignKey(AssessmentSection, on_delete=models.PROTECT, related_name="source_pool_mappings")
    target_section = models.ForeignKey(AssessmentSection, on_delete=models.PROTECT, related_name="target_pool_mappings")
    is_enabled = models.BooleanField(default=True)
    question_quota = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text="Optional quota drawn specifically from this pool group into the target section",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["assessment", "pool_source", "source_section"]
        constraints = [
            models.UniqueConstraint(
                fields=["pool_source", "source_section"],
                name="uniq_pool_source_section_mapping",
            ),
        ]

    def __str__(self):
        return f"{self.assessment.code}: {self.pool_source.pool.code}[{self.source_section.code}] -> {self.target_section.code}"



class Candidate(models.Model):
    """
    Candidate registered specifically for assessments. Belongs to a managed College record.
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    full_name = models.CharField(max_length=150)
    register_number = models.CharField(max_length=100)
    college = models.CharField(max_length=200, help_text="College / Institution name (legacy text)")
    college_ref = models.ForeignKey(
        College,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="candidates",
        help_text="Managed college relationship",
    )
    email = models.EmailField(db_index=True)
    department = models.CharField(max_length=150, help_text="Department / Course")
    department_ref = models.ForeignKey(
        Department,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="candidates",
        help_text="Managed department relationship",
    )
    section_ref = models.ForeignKey(
        CollegeSection,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="candidates",
        help_text="Optional managed section within department",
    )
    year_of_study = models.CharField(max_length=50, help_text="e.g. 1st Year, 2nd Year, Final Year")
    phone_number = models.CharField(max_length=30, blank=True, default="", help_text="Mobile / contact phone number")
    is_active = models.BooleanField(default=True, db_index=True, help_text="Candidate eligibility status")
    
    # Optional link to formal User account (once activated/approved)
    user = models.OneToOneField(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="assessment_candidate",
    )
    
    # Expiring single-use activation token for later account claim
    activation_token = models.CharField(max_length=100, blank=True, default="", db_index=True)
    activation_token_expires_at = models.DateTimeField(null=True, blank=True)
    is_email_verified = models.BooleanField(default=False)
    is_simulation = models.BooleanField(
        default=False,
        db_index=True,
        help_text="True if this candidate is an isolated simulation identity for admin test runs",
    )
    
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            # College-scoped uniqueness for register_number, plus global uniqueness for normalized email
            models.UniqueConstraint(fields=["college", "register_number"], name="uniq_candidate_college_regno"),
            models.UniqueConstraint(fields=["email"], name="uniq_candidate_email"),
        ]
        indexes = [
            models.Index(fields=["register_number"], name="cand_regno_idx"),
            models.Index(fields=["college_ref", "register_number"], name="cand_college_regno_idx"),
        ]

    def clean(self):
        if self.email:
            self.email = self.email.strip().lower()
        if self.register_number:
            self.register_number = self.register_number.strip().upper()
        if self.full_name:
            self.full_name = self.full_name.strip()
        if self.college_ref and not self.college:
            self.college = self.college_ref.name
        elif self.college:
            self.college = self.college.strip()
        if self.section_ref_id and not self.department_ref_id:
            self.department_ref = self.section_ref.department
        if self.department_ref_id:
            if self.college_ref_id and self.department_ref.college_id != self.college_ref_id:
                raise ValidationError({"department_ref": "Selected department does not belong to the selected college."})
            if not self.college_ref_id:
                self.college_ref = self.department_ref.college
                self.college = self.department_ref.college.name
            self.department = self.department_ref.name
        if self.section_ref_id and self.department_ref_id:
            if self.section_ref.department_id != self.department_ref_id:
                raise ValidationError({"section_ref": "Selected section does not belong to the selected department."})

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.full_name} ({self.register_number} - {self.college})"


class Drive(models.Model):
    """
    Organized recruitment drive, campus placement, or institutional examination event
    that groups multiple assessments with unified scheduling and candidate registrations.
    """
    class Status(models.TextChoices):
        DRAFT = "DRAFT", "Draft"
        UPCOMING = "UPCOMING", "Upcoming"
        ACTIVE = "ACTIVE", "Active"
        COMPLETED = "COMPLETED", "Completed"
        ARCHIVED = "ARCHIVED", "Archived"

    class Visibility(models.TextChoices):
        PUBLIC = "PUBLIC", "Public"
        INVITE_ONLY = "INVITE_ONLY", "Invite Only"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=255, help_text="Drive title (e.g. Campus Recruitment 2026)")
    code = models.CharField(max_length=64, unique=True, db_index=True, help_text="Unique drive code")
    drive_code = models.CharField(
        max_length=8,
        unique=True,
        null=True,
        blank=True,
        db_index=True,
        help_text="Unique 8-digit numeric access code for student registration",
    )
    description = models.TextField(blank=True, default="", help_text="Detailed description and instructions")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT, db_index=True)
    visibility = models.CharField(max_length=20, choices=Visibility.choices, default=Visibility.PUBLIC, db_index=True)

    start_date = models.DateTimeField(null=True, blank=True, help_text="Drive operational start timestamp")
    end_date = models.DateTimeField(null=True, blank=True, help_text="Drive operational end timestamp")
    registration_start = models.DateTimeField(null=True, blank=True, help_text="Candidate registration window start")
    registration_end = models.DateTimeField(null=True, blank=True, help_text="Candidate registration window end")

    assessments = models.ManyToManyField(
        "Assessment",
        through="DriveAssessment",
        blank=True,
        related_name="drives",
        help_text="Assessments included in this drive",
    )
    eligible_colleges = models.ManyToManyField(
        College,
        blank=True,
        related_name="eligible_drives",
        help_text="Optional colleges eligible for this drive",
    )

    created_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="created_drives",
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Drive"
        verbose_name_plural = "Drives"

    def clean(self):
        if self.name:
            self.name = self.name.strip()
        if self.code:
            self.code = self.code.strip().upper()
        if not self.drive_code:
            import secrets
            for _ in range(200):
                cand = str(secrets.randbelow(90000000) + 10000000)
                if not Drive.objects.filter(drive_code=cand).exists():
                    self.drive_code = cand
                    break
            if not self.drive_code:
                import time
                self.drive_code = str(int(time.time()))[-8:]
        else:
            self.drive_code = str(self.drive_code).strip()

    def save(self, *args, **kwargs):
        self.clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.code} / {self.drive_code or 'NO_CODE'})"


class DriveAssessment(models.Model):
    """
    Through model connecting Drive and Assessment with sequencing and registration controls.
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    drive = models.ForeignKey(
        Drive,
        on_delete=models.CASCADE,
        related_name="drive_assessments",
    )
    assessment = models.ForeignKey(
        Assessment,
        on_delete=models.CASCADE,
        related_name="assessment_drives",
    )
    display_order = models.PositiveIntegerField(default=0, help_text="Display order sequence within the drive")
    status = models.CharField(
        max_length=20,
        default="ACTIVE",
        choices=[("ACTIVE", "Active"), ("INACTIVE", "Inactive")],
        db_index=True,
        help_text="Status of association",
    )
    is_required = models.BooleanField(default=True, help_text="Whether this assessment is mandatory in the drive")
    registration_enabled = models.BooleanField(default=True, help_text="Whether registrations for this assessment are enabled in this drive")
    created_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="created_drive_assessments",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["display_order", "created_at"]
        unique_together = [("drive", "assessment")]
        verbose_name = "Drive Assessment"
        verbose_name_plural = "Drive Assessments"

    def __str__(self):
        return f"{self.drive.name} -> {self.assessment.title}"


class DriveRegistration(models.Model):
    """
    Represents candidate registration for a specific Drive.
    """
    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending Review"
        REGISTERED = "REGISTERED", "Registered"
        APPROVED = "APPROVED", "Approved"
        REJECTED = "REJECTED", "Rejected"
        CANCELLED = "CANCELLED", "Cancelled"

    class Source(models.TextChoices):
        PUBLIC_URL = "PUBLIC_URL", "Public URL"
        INVITE_LINK = "INVITE_LINK", "Drive Invitation Link"
        ACCESS_CODE = "ACCESS_CODE", "Direct Access Code"
        ADMIN_ASSIGNED = "ADMIN_ASSIGNED", "Admin Assigned"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    drive = models.ForeignKey(
        Drive,
        on_delete=models.CASCADE,
        related_name="registrations",
    )
    candidate = models.ForeignKey(
        Candidate,
        on_delete=models.CASCADE,
        related_name="drive_registrations",
    )
    registration_status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.REGISTERED,
        db_index=True,
    )
    registration_source = models.CharField(
        max_length=20,
        choices=Source.choices,
        default=Source.PUBLIC_URL,
    )
    notes = models.TextField(blank=True, default="")
    registered_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-registered_at"]
        unique_together = [("drive", "candidate")]
        verbose_name = "Drive Registration"
        verbose_name_plural = "Drive Registrations"

    def __str__(self):
        return f"{self.candidate.full_name} -> {self.drive.name} ({self.registration_status})"


class DriveInvitation(models.Model):
    """
    Manages drive invitation tokens and access codes for invite-only drives.
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    drive = models.ForeignKey(
        Drive,
        on_delete=models.CASCADE,
        related_name="invitations",
    )
    token_hash = models.CharField(max_length=128, db_index=True, help_text="Cryptographic hash or unique invitation token")
    access_code = models.CharField(max_length=32, blank=True, null=True, db_index=True, help_text="Short access code for direct entry")
    label = models.CharField(max_length=120, blank=True, default="", help_text="Optional label (e.g. 'Batch 1')")
    expires_at = models.DateTimeField(null=True, blank=True, help_text="Optional expiration timestamp")
    max_uses = models.PositiveIntegerField(null=True, blank=True, help_text="Maximum allowed redemptions (null = unlimited)")
    usage_count = models.PositiveIntegerField(default=0, help_text="Count of successful registrations using this invitation")
    is_active = models.BooleanField(default=True, db_index=True)
    created_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="created_drive_invitations",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Drive Invitation"
        verbose_name_plural = "Drive Invitations"

    def is_valid(self) -> bool:
        from django.utils import timezone
        if not self.is_active:
            return False
        if self.expires_at and timezone.now() > self.expires_at:
            return False
        if self.max_uses is not None and self.usage_count >= self.max_uses:
            return False
        return True


class AssessmentAttempt(models.Model):
    class State(models.TextChoices):
        CREATED = "CREATED", "Created"
        IN_PROGRESS = "IN_PROGRESS", "In Progress"
        SUBMITTED = "SUBMITTED", "Submitted"
        TIMED_OUT = "TIMED_OUT", "Timed Out"
        FLAGGED_FOR_REVIEW = "FLAGGED_FOR_REVIEW", "Flagged for Review"
        AUTO_SUBMITTED = "AUTO_SUBMITTED", "Auto-Submitted (Violation)"
        COMPLETED_PENDING_MANUAL_EVALUATION = "COMPLETED_PENDING_MANUAL_EVALUATION", "Completed (Pending Manual Evaluation)"
        ABANDONED = "ABANDONED", "Abandoned"
        REVOKED = "REVOKED", "Revoked"

    COMPLETED_STATES = [
        State.SUBMITTED,
        State.TIMED_OUT,
        State.FLAGGED_FOR_REVIEW,
        State.AUTO_SUBMITTED,
        State.COMPLETED_PENDING_MANUAL_EVALUATION,
    ]

    TERMINAL_STATES = [
        State.SUBMITTED,
        State.TIMED_OUT,
        State.FLAGGED_FOR_REVIEW,
        State.AUTO_SUBMITTED,
        State.COMPLETED_PENDING_MANUAL_EVALUATION,
        State.ABANDONED,
        State.REVOKED,
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    candidate = models.ForeignKey(Candidate, on_delete=models.CASCADE, related_name="attempts")
    config = models.ForeignKey(AssessmentConfig, null=True, blank=True, on_delete=models.PROTECT, related_name="attempts")
    snapshot_duration_minutes = models.PositiveIntegerField(default=60, help_text="Snapshotted attempt duration limit")
    snapshot_total_marks = models.PositiveIntegerField(default=50, help_text="Snapshotted total marks obtainable")
    snapshot_tab_switch_limit = models.PositiveIntegerField(default=2, help_text="Snapshotted allowed tab switch warning limit")
    assessment = models.ForeignKey(
        Assessment,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="attempts",
        help_text="Associated multi-assessment entity",
    )
    
    state = models.CharField(max_length=40, choices=State.choices, default=State.CREATED, db_index=True)
    started_at = models.DateTimeField(null=True, blank=True)
    deadline = models.DateTimeField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    
    # Computed marks (Backend authoritative)
    aptitude_score = models.IntegerField(default=0)
    coding_score = models.IntegerField(default=0)
    total_score = models.IntegerField(default=0)
    percentage = models.FloatField(default=0.0)
    section_scores = models.JSONField(
        default=dict,
        blank=True,
        help_text="Dynamic section score breakdown: {section_code: {score, max_marks, correct, total_questions, percentage}}",
    )
    
    # Integrity flags
    tab_switch_count = models.PositiveIntegerField(default=0)
    fullscreen_exit_count = models.PositiveIntegerField(default=0)
    is_flagged = models.BooleanField(default=False)
    flag_reason = models.TextField(blank=True, default="")
    auto_submitted_reason = models.CharField(max_length=255, blank=True, default="")
    auto_submitted_trigger_event = models.CharField(max_length=64, blank=True, default="")
    
    # Connection Health & Disconnection Grace Policy
    last_heartbeat = models.DateTimeField(null=True, blank=True)
    is_paused = models.BooleanField(default=False)
    paused_at = models.DateTimeField(null=True, blank=True)
    total_paused_seconds = models.PositiveIntegerField(default=0)
    max_disconnection_grace_seconds = models.PositiveIntegerField(
        default=600,
        help_text="Maximum cumulative grace extension allowed for genuine network outages",
    )

    # Student Recovery & Admin Overrides
    recovery_count = models.PositiveIntegerField(default=0, help_text="Count of successful accidental-exit recoveries used by student (max 1 self-service)")
    admin_recovery_granted = models.PositiveIntegerField(default=0, help_text="Count of additional recoveries granted by an administrator")
    last_recovery_at = models.DateTimeField(null=True, blank=True, help_text="Timestamp of most recent recovery execution")
    recovery_metadata = models.JSONField(default=dict, blank=True, help_text="Session/device recovery audit metadata")
    is_reassigned = models.BooleanField(default=False, help_text="True if candidate was granted a separate new attempt by an admin")
    is_simulation = models.BooleanField(
        default=False,
        db_index=True,
        help_text="True if this is an Admin Test Run simulation attempt (isolated from production metrics)",
    )
    is_seb_verified = models.BooleanField(
        default=False,
        help_text="True if attempt was launched and verified via Safe Exam Browser",
    )
    camera_calibrated = models.BooleanField(
        default=False,
        help_text="True if candidate completed head movement camera calibration",
    )
    camera_calibration_data = models.JSONField(
        default=dict,
        blank=True,
        help_text="Audit details of camera calibration steps and timestamps",
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["candidate", "state"]),
            models.Index(fields=["candidate", "assessment", "state"]),
            models.Index(fields=["assessment", "state"], name="attempt_assess_state_idx"),
            models.Index(fields=["state", "deadline"]),
            models.Index(fields=["is_paused", "state"]),
        ]

    def __str__(self):
        return f"{self.candidate.full_name} - {self.state} ({self.total_score}/50)"

    def is_expired(self):
        if not self.deadline:
            return False
        now = timezone.now()
        if self.is_paused and self.paused_at:
            remaining_grace = max(0, self.max_disconnection_grace_seconds - self.total_paused_seconds)
            if (now - self.paused_at).total_seconds() > remaining_grace:
                return True
            return False
        return now > self.deadline

    def get_remaining_seconds(self):
        if not self.deadline:
            return 0
        now = timezone.now()
        if self.is_paused and self.paused_at:
            diff = (self.deadline - self.paused_at).total_seconds()
            return max(0, int(diff))
        diff = (self.deadline - now).total_seconds()
        return max(0, int(diff))

    def pause_attempt(self, at_time=None):
        if self.state != self.State.IN_PROGRESS or self.is_paused:
            return False
        now = at_time or timezone.now()
        self.is_paused = True
        self.paused_at = now
        self.save(update_fields=["is_paused", "paused_at", "updated_at"])
        return True

    def resume_attempt(self, at_time=None):
        if not self.is_paused or not self.paused_at:
            return 0
        now = at_time or timezone.now()
        outage_duration = int((now - self.paused_at).total_seconds())
        remaining_grace = max(0, self.max_disconnection_grace_seconds - self.total_paused_seconds)
        credited_seconds = min(max(0, outage_duration), remaining_grace)

        if credited_seconds > 0:
            self.deadline = self.deadline + timedelta(seconds=credited_seconds)
            self.total_paused_seconds += credited_seconds

        self.is_paused = False
        self.paused_at = None
        self.last_heartbeat = now
        self.save(update_fields=["is_paused", "paused_at", "deadline", "total_paused_seconds", "last_heartbeat", "updated_at"])
        return credited_seconds
    ALLOWED_TRANSITIONS = {
        State.CREATED: {State.IN_PROGRESS, State.ABANDONED, State.REVOKED},
        State.IN_PROGRESS: {
            State.SUBMITTED,
            State.TIMED_OUT,
            State.FLAGGED_FOR_REVIEW,
            State.AUTO_SUBMITTED,
            State.COMPLETED_PENDING_MANUAL_EVALUATION,
            State.ABANDONED,
            State.REVOKED,
        },
        State.SUBMITTED: {State.REVOKED},
        State.TIMED_OUT: {State.REVOKED},
        State.FLAGGED_FOR_REVIEW: {State.SUBMITTED, State.REVOKED},
        State.AUTO_SUBMITTED: {State.SUBMITTED, State.REVOKED},
        State.COMPLETED_PENDING_MANUAL_EVALUATION: {State.SUBMITTED, State.REVOKED},
        State.ABANDONED: set(),
        State.REVOKED: set(),
    }

    def can_transition_to(self, target_state: str) -> bool:
        allowed = self.ALLOWED_TRANSITIONS.get(self.state, set())
        return target_state in allowed

    def transition_to(self, target_state: str, save=True, reason=""):
        if self.state == target_state:
            return
        if not self.can_transition_to(target_state):
            raise ValidationError(f"Invalid attempt state transition from {self.state} to {target_state}")
        self.state = target_state
        if reason:
            if not self.flag_reason:
                self.flag_reason = reason
            else:
                self.flag_reason = f"{self.flag_reason} | {reason}".strip(" |")
        if save:
            self.save(update_fields=["state", "flag_reason", "updated_at"])

    @property
    def is_stale_heartbeat(self) -> bool:
        if self.state != self.State.IN_PROGRESS or not self.last_heartbeat:
            return False
        return (timezone.now() - self.last_heartbeat).total_seconds() > 90

    @property
    def is_connected(self) -> bool:
        if self.state != self.State.IN_PROGRESS:
            return False
        if self.is_paused or not self.last_heartbeat:
            return False
        return (timezone.now() - self.last_heartbeat).total_seconds() <= 90



class AttemptQuestionSnapshot(models.Model):
    """
    Immutable snapshot of the exact 50 questions selected for a candidate attempt,
    including the stable randomized option ordering for that attempt.
    """
    attempt = models.ForeignKey(AssessmentAttempt, on_delete=models.CASCADE, related_name="question_snapshots")
    question = models.ForeignKey(QuestionBank, on_delete=models.PROTECT, related_name="attempt_snapshots")
    question_order = models.PositiveIntegerField(help_text="1 to 50 ordering in attempt")
    section_type = models.CharField(max_length=50, db_index=True, help_text="Section identifier")
    
    # Captured prompt and shuffled options mapping for student rendering
    prompt = models.TextField()
    option_a_text = models.TextField()
    option_b_text = models.TextField()
    option_c_text = models.TextField()
    option_d_text = models.TextField()
    
    # The actual original key that maps to the correct option for this shuffled display
    correct_option_key = models.CharField(max_length=1, help_text="A, B, C, or D for this snapshot display")
    
    # Immutable snapshot for coding questions
    programming_data = models.JSONField(default=dict, blank=True, help_text="Immutable snapshot of problem statement, constraints, formats, limits, boilerplate, and test cases")

    # Student's answer
    selected_option = models.CharField(max_length=1, blank=True, default="", help_text="A, B, C, or D")
    is_correct = models.BooleanField(null=True, blank=True)
    answered_at = models.DateTimeField(null=True, blank=True)
    
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["attempt", "question_order"]
        constraints = [
            models.UniqueConstraint(fields=["attempt", "question_order"], name="uniq_attempt_question_order"),
            models.UniqueConstraint(fields=["attempt", "question"], name="uniq_attempt_question_dup"),
        ]

    def __str__(self):
        return f"Attempt {self.attempt_id} - Q{self.question_order} ({self.section_type})"

class AdminAccessGrant(models.Model):
    """
    Explicit administrative permission grant providing access, retakes, or extra recovery.
    """
    class GrantType(models.TextChoices):
        RETRIEVE_ACCESS = "RETRIEVE_ACCESS", "Retrieve Access Token / Credentials"
        REASSIGN_NEW_ATTEMPT = "REASSIGN_NEW_ATTEMPT", "Reassign New Attempt"
        EXTRA_RECOVERY = "EXTRA_RECOVERY", "Grant Extra Recovery Session"
        UNLOCK_FLAGGED = "UNLOCK_FLAGGED", "Unlock Flagged Attempt"
        CAMERA_BYPASS = "CAMERA_BYPASS", "Camera Calibration Bypass"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    candidate = models.ForeignKey(Candidate, on_delete=models.CASCADE, related_name="access_grants")
    assessment = models.ForeignKey(Assessment, on_delete=models.CASCADE, related_name="access_grants")
    grant_type = models.CharField(max_length=40, choices=GrantType.choices)
    reason = models.TextField(help_text="Mandatory administrative reason for this authorization")
    authorized_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="authorized_access_grants",
    )
    is_used = models.BooleanField(default=False)
    used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["candidate", "assessment", "is_used"]),
            models.Index(fields=["grant_type", "created_at"]),
        ]

    def __str__(self):
        return f"{self.grant_type} for {self.candidate.register_number} by {self.authorized_by}"


class RecoveryEvent(models.Model):
    """
    Detailed audit log of each accidental-exit or admin-granted session restoration.
    """
    class RecoveryType(models.TextChoices):
        STUDENT_SELF_SERVICE = "STUDENT_SELF_SERVICE", "Student Self-Service Recovery"
        ADMIN_AUTHORIZED = "ADMIN_AUTHORIZED", "Admin Authorized Recovery"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    attempt = models.ForeignKey(AssessmentAttempt, on_delete=models.CASCADE, related_name="recovery_events")
    recovery_type = models.CharField(max_length=30, choices=RecoveryType.choices)
    grant = models.ForeignKey(AdminAccessGrant, null=True, blank=True, on_delete=models.SET_NULL, related_name="recovery_events")
    session_key = models.CharField(max_length=100, blank=True, default="")
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.TextField(blank=True, default="")
    timer_remaining_seconds = models.PositiveIntegerField(default=0)
    answers_restored_count = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["attempt", "recovery_type"]),
            models.Index(fields=["created_at"]),
        ]

    def __str__(self):
        return f"{self.recovery_type} on {self.attempt_id} at {self.created_at}"



class IntegrityEvent(models.Model):
    class EventType(models.TextChoices):
        ATTEMPT_STARTED = "ATTEMPT_STARTED", "Attempt Started"
        FULLSCREEN_ENTER = "FULLSCREEN_ENTER", "Full-screen Entered"
        FULLSCREEN_EXIT = "FULLSCREEN_EXIT", "Full-screen Exited"
        TAB_HIDDEN = "TAB_HIDDEN", "Tab Switched / Hidden"
        TAB_VISIBLE = "TAB_VISIBLE", "Tab Restored / Visible"
        RECONNECTED = "RECONNECTED", "Connection Restored"
        SUBMITTED = "SUBMITTED", "Submitted"
        TIMED_OUT = "TIMED_OUT", "Timed Out"
        DEVTOOLS_SHORTCUT = "DEVTOOLS_SHORTCUT", "Developer Tools Shortcut Attempt"
        CONTEXT_MENU_BLOCKED = "CONTEXT_MENU_BLOCKED", "Context Menu Blocked"
        WINDOW_BLUR = "WINDOW_BLUR", "Window Focus Lost / Blur"

    attempt = models.ForeignKey(AssessmentAttempt, on_delete=models.CASCADE, related_name="integrity_events")
    event_type = models.CharField(max_length=40, choices=EventType.choices)
    event_id = models.CharField(max_length=100, blank=True, default="", db_index=True, help_text="Client deduplication token")
    client_timestamp = models.DateTimeField(null=True, blank=True)
    server_timestamp = models.DateTimeField(auto_now_add=True)
    metadata = models.JSONField(blank=True, default=dict)

    # Review workflow
    is_reviewed = models.BooleanField(default=False, db_index=True)
    review_notes = models.TextField(blank=True, default="")
    reviewed_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="reviewed_integrity_events",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-server_timestamp"]
        indexes = [
            models.Index(fields=["attempt", "event_id"]),
            models.Index(fields=["attempt", "server_timestamp"], name="integ_att_srvts_idx"),
            models.Index(fields=["attempt", "event_type", "server_timestamp"], name="integ_att_type_ts_idx"),
            models.Index(fields=["is_reviewed", "server_timestamp"]),
        ]

    def __str__(self):
        return f"{self.attempt_id} - {self.event_type} at {self.server_timestamp}"


class AssessmentAuditLog(models.Model):
    """
    Persisted audit trail for consequential administrative operations.
    """
    class Action(models.TextChoices):
        ASSESSMENT_CREATED = "ASSESSMENT_CREATED", "Assessment Created"
        ASSESSMENT_UPDATED = "ASSESSMENT_UPDATED", "Assessment Updated"
        ASSESSMENT_PREPARED = "ASSESSMENT_PREPARED", "Assessment Prepared / Validated"
        ASSESSMENT_OPENED = "ASSESSMENT_OPENED", "Assessment Opened"
        ASSESSMENT_CLOSED = "ASSESSMENT_CLOSED", "Assessment Closed"
        ASSESSMENT_ARCHIVED = "ASSESSMENT_ARCHIVED", "Assessment Archived"
        COLLEGE_ASSIGNED = "COLLEGE_ASSIGNED", "College Assigned"
        COLLEGE_REMOVED = "COLLEGE_REMOVED", "College Removed"
        COLLEGE_CREATED = "COLLEGE_CREATED", "College Created"
        COLLEGE_UPDATED = "COLLEGE_UPDATED", "College Updated"
        COLLEGE_STATUS_TOGGLED = "COLLEGE_STATUS_TOGGLED", "College Status Changed"
        DEPARTMENT_CREATED = "DEPARTMENT_CREATED", "College Department Created"
        DEPARTMENT_UPDATED = "DEPARTMENT_UPDATED", "College Department Updated"
        SECTION_CREATED = "SECTION_CREATED", "College Section Created"
        SECTION_UPDATED = "SECTION_UPDATED", "College Section Updated"
        CANDIDATES_IMPORTED = "CANDIDATES_IMPORTED", "Candidates Imported"
        QUESTIONS_IMPORTED = "QUESTIONS_IMPORTED", "Questions Imported"
        QUESTIONS_ASSIGNED = "QUESTIONS_ASSIGNED", "Questions Assigned to Assessment Pool"
        RESULTS_RELEASED = "RESULTS_RELEASED", "Assessment Results Released"
        RESULTS_UNRELEASED = "RESULTS_UNRELEASED", "Assessment Results Withheld"
        CANDIDATE_ANONYMIZED = "CANDIDATE_ANONYMIZED", "Candidate Anonymized"
        CANDIDATE_DELETED = "CANDIDATE_DELETED", "Candidate Deleted"
        CANDIDATES_BULK_DELETED = "CANDIDATES_BULK_DELETED", "Candidates Bulk Deleted"
        COLLEGES_BULK_DELETED = "COLLEGES_BULK_DELETED", "Colleges Bulk Deleted"
        ASSESSMENTS_BULK_DELETED = "ASSESSMENTS_BULK_DELETED", "Assessments Bulk Deleted"
        SECTIONS_BULK_DELETED = "SECTIONS_BULK_DELETED", "Sections Bulk Deleted"
        ATTEMPT_DELETED = "ATTEMPT_DELETED", "Attempt Deleted"
        ATTEMPTS_BULK_DELETED = "ATTEMPTS_BULK_DELETED", "Attempts Bulk Deleted"
        INTEGRITY_EVENT_DELETED = "INTEGRITY_EVENT_DELETED", "Integrity Event Deleted"
        INTEGRITY_EVENTS_BULK_DELETED = "INTEGRITY_EVENTS_BULK_DELETED", "Integrity Events Bulk Deleted"
        USER_DELETED = "USER_DELETED", "User Deleted"
        USER_STATUS_TOGGLED = "USER_STATUS_TOGGLED", "User Status Changed"
        PDF_UPLOADED = "PDF_UPLOADED", "Assessment PDF Uploaded"
        PDF_REPLACED = "PDF_REPLACED", "Assessment PDF Replaced"
        PDF_DELETED = "PDF_DELETED", "Assessment PDF Deleted"
        CODE_SUBMISSION_REVIEWED = "CODE_SUBMISSION_REVIEWED", "Code Submission Reviewed"
        ATTEMPT_REVOKED = "ATTEMPT_REVOKED", "Attempt Revoked"
        COLLEGE_MERGED = "COLLEGE_MERGED", "College Merged"
        STUDENT_RECOVERY_USED = "STUDENT_RECOVERY_USED", "Student Self-Service Recovery Used"
        ADMIN_RECOVERY_GRANTED = "ADMIN_RECOVERY_GRANTED", "Admin Granted Additional Attempt Recovery"
        CANDIDATE_REASSIGNED_NEW_ATTEMPT = "CANDIDATE_REASSIGNED_NEW_ATTEMPT", "Admin Authorized New Candidate Attempt"
        CANDIDATE_ASSIGNED_ASSESSMENT = "CANDIDATE_ASSIGNED_ASSESSMENT", "Candidate Assigned to Assessment"
        QUESTION_ARCHIVED = "QUESTION_ARCHIVED", "Question Bank Item Archived"
        QUESTION_UNARCHIVED = "QUESTION_UNARCHIVED", "Question Bank Item Unarchived"
        QUESTION_DELETED = "QUESTION_DELETED", "Question Bank Item Deleted"
        QUESTION_POOL_CREATED = "QUESTION_POOL_CREATED", "Question Pool Created"
        QUESTION_POOL_UPDATED = "QUESTION_POOL_UPDATED", "Question Pool Updated"
        QUESTION_POOL_DELETED = "QUESTION_POOL_DELETED", "Question Pool Deleted"
        ADMIN_ACCESS_GRANTED = "ADMIN_ACCESS_GRANTED", "Admin Access Grant Created"
        DRIVE_CREATED = "DRIVE_CREATED", "Drive Created"
        DRIVE_UPDATED = "DRIVE_UPDATED", "Drive Updated"
        DRIVE_ARCHIVED = "DRIVE_ARCHIVED", "Drive Archived"
        DRIVE_DELETED = "DRIVE_DELETED", "Drive Deleted"
        DRIVE_ASSESSMENT_ADDED = "DRIVE_ASSESSMENT_ADDED", "Assessment Added to Drive"
        DRIVE_ASSESSMENT_REMOVED = "DRIVE_ASSESSMENT_REMOVED", "Assessment Removed from Drive"
        DRIVE_INVITATION_CREATED = "DRIVE_INVITATION_CREATED", "Drive Invitation Created"
        DRIVE_INVITATION_REVOKED = "DRIVE_INVITATION_REVOKED", "Drive Invitation Revoked"
        ACTION_REVERSED = "ACTION_REVERSED", "Administrative Action Reversed / Undone"
        INSTITUTION_REQUESTED = "INSTITUTION_REQUESTED", "Student Institution Requested"
        PROCTORING_SESSION_REVIEWED = "PROCTORING_SESSION_REVIEWED", "Proctoring Session Reviewed"
        DRIVE_CODE_REGENERATED = "DRIVE_CODE_REGENERATED", "Drive Access Code Regenerated"
        ORPHANS_RECONCILED = "ORPHANS_RECONCILED", "Orphaned Assessments Reconciled"

    class ReversalStatus(models.TextChoices):
        NOT_REVERSIBLE = "NOT_REVERSIBLE", "Not Reversible"
        REVERSIBLE = "REVERSIBLE", "Reversible"
        REVERSED = "REVERSED", "Reversed"
        FAILED = "FAILED", "Reversal Failed"

    action = models.CharField(max_length=40, choices=Action.choices, db_index=True)
    entity_type = models.CharField(max_length=30, db_index=True, help_text="ASSESSMENT, COLLEGE, CANDIDATE, DRIVE")
    entity_id = models.CharField(max_length=100, db_index=True)
    performed_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="assessment_audit_logs",
    )
    performed_by_name = models.CharField(max_length=150, blank=True, default="")
    timestamp = models.DateTimeField(auto_now_add=True, db_index=True)
    details = models.JSONField(blank=True, default=dict)

    # Undo and Reversibility infrastructure
    is_reversible = models.BooleanField(default=False, db_index=True)
    reversal_status = models.CharField(
        max_length=20,
        choices=ReversalStatus.choices,
        default=ReversalStatus.NOT_REVERSIBLE,
        db_index=True,
    )
    previous_state = models.JSONField(blank=True, default=dict)
    new_state = models.JSONField(blank=True, default=dict)
    reversed_at = models.DateTimeField(null=True, blank=True)
    reversed_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="reversed_audit_logs",
    )
    reversed_by_log = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="reversal_events",
    )

    class Meta:
        ordering = ["-timestamp"]
        indexes = [
            models.Index(fields=["entity_type", "entity_id"]),
            models.Index(fields=["action", "timestamp"]),
        ]

    def __str__(self):
        return f"{self.action} on {self.entity_type} {self.entity_id} by {self.performed_by_name or 'System'}"


class AssessmentPdfDocument(models.Model):
    """
    Durable storage for assessment question paper PDF.
    Supports Neon Object Storage / S3 backend, local FileField storage,
    and optional database binary backup for local dev resilience.
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    assessment = models.OneToOneField(
        Assessment,
        on_delete=models.CASCADE,
        related_name="pdf_document",
        help_text="Assessment this question paper PDF belongs to",
    )
    file = models.FileField(upload_to="assessment_pdfs/", null=True, blank=True)
    binary_data = models.BinaryField(null=True, blank=True, help_text="Durable storage copy for ephemeral container resilience")
    s3_key = models.CharField(max_length=512, blank=True, null=True, help_text="Object key in S3-compatible Neon storage")
    s3_bucket = models.CharField(max_length=255, blank=True, null=True, help_text="S3 bucket name")
    original_filename = models.CharField(max_length=255, help_text="Sanitized original upload filename")
    file_size = models.PositiveIntegerField(help_text="File size in bytes")
    sha256 = models.CharField(max_length=64, db_index=True, help_text="SHA-256 content checksum")
    content_type = models.CharField(max_length=100, default="application/pdf")
    uploaded_at = models.DateTimeField(auto_now_add=True)
    uploaded_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="uploaded_assessment_pdfs",
    )

    class Meta:
        ordering = ["-uploaded_at"]

    def __str__(self):
        return f"PDF for {self.assessment.code} ({self.original_filename})"

    def delete(self, *args, **kwargs):
        if self.s3_key:
            try:
                from .storage_service import AssessmentPdfStorageService
                AssessmentPdfStorageService.delete_pdf_object(self.s3_key, self.s3_bucket)
            except Exception:
                pass
        if self.file:
            try:
                self.file.delete(save=False)
            except Exception:
                pass
        super().delete(*args, **kwargs)

    def get_file_bytes(self) -> bytes:
        """
        Retrieves raw PDF bytes. Checks:
        1. S3 / Neon Object Storage if s3_key is present and storage is configured.
        2. Local disk file if available.
        3. Durable binary_data database column fallback.
        """
        if self.s3_key:
            try:
                from .storage_service import AssessmentPdfStorageService
                if AssessmentPdfStorageService.is_configured():
                    data = AssessmentPdfStorageService.get_pdf_bytes(self.s3_key, self.s3_bucket)
                    if data:
                        return data
            except Exception as e:
                import logging
                logging.getLogger(__name__).warning("Failed to read PDF from S3 key %s: %s", self.s3_key, e)

        if self.file:
            try:
                self.file.open("rb")
                data = self.file.read()
                self.file.close()
                if data:
                    return data
            except Exception:
                pass
        if self.binary_data:
            return bytes(self.binary_data)
        return b""


class AssessmentRegistration(models.Model):
    """
    Direct student-to-assessment registration record.
    Authoritative operational link between Candidate and Assessment.
    Drive association is recorded as metadata for grouped reporting.
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    assessment = models.ForeignKey(
        Assessment,
        on_delete=models.CASCADE,
        related_name="candidate_registrations",
    )
    candidate = models.ForeignKey(
        Candidate,
        on_delete=models.CASCADE,
        related_name="assessment_registrations",
    )
    drive = models.ForeignKey(
        Drive,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="assessment_registrations",
        help_text="Optional Drive context through which candidate registered",
    )
    registered_at = models.DateTimeField(auto_now_add=True, db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        ordering = ["-registered_at"]
        constraints = [
            models.UniqueConstraint(fields=["assessment", "candidate"], name="uniq_assessment_candidate_reg"),
        ]
        verbose_name = "Assessment Registration"
        verbose_name_plural = "Assessment Registrations"

    def __str__(self):
        return f"{self.candidate.full_name} -> {self.assessment.code}"


class ProgrammingQuestion(models.Model):
    """
    Extends a QuestionBank coding item with structured execution parameters,
    boilerplate code, comparison policy, and execution constraints.
    """
    class ComparisonMode(models.TextChoices):
        EXACT = "EXACT", "Exact Match"
        TRIMMED = "TRIMMED", "Trimmed Output (Default)"
        WHITESPACE_NORMALIZED = "WHITESPACE_NORMALIZED", "Whitespace-Normalized"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    question = models.OneToOneField(
        QuestionBank,
        on_delete=models.CASCADE,
        related_name="programming_details",
    )
    problem_statement = models.TextField(help_text="Full markdown problem statement")
    constraints = models.TextField(blank=True, default="", help_text="Input/output and time/memory constraints")
    input_format = models.TextField(blank=True, default="", help_text="Input format description")
    output_format = models.TextField(blank=True, default="", help_text="Output format description")
    allowed_languages = models.JSONField(default=list, help_text="List of allowed languages, e.g. ['python', 'java']")
    boilerplate_code = models.JSONField(default=dict, blank=True, help_text="Boilerplate code dictionary keyed by language")
    time_limit_seconds = models.FloatField(default=2.0, help_text="Execution time limit per test case in seconds")
    memory_limit_mb = models.PositiveIntegerField(default=256, help_text="Memory limit in megabytes")
    comparison_mode = models.CharField(
        max_length=32,
        choices=ComparisonMode.choices,
        default=ComparisonMode.TRIMMED,
        help_text="Default output comparison policy (TRIMMED normalizes line endings and strips trailing line whitespace)",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"Programming Details for: {self.question.prompt[:40]}"


class ProgrammingTestCase(models.Model):
    """
    Test cases for browser-side coding execution & grading of programming questions.
    Distinguishes SAMPLE (shown as examples), ADDITIONAL (extra visible/configured), and HIDDEN cases.
    Note: Because execution runs in the candidate browser, test cases delivered to the browser are not
    cryptographically hidden from inspection in client DevTools/network traces.
    """
    class VisibilityScope(models.TextChoices):
        SAMPLE = "SAMPLE", "Sample / Public"
        ADDITIONAL = "ADDITIONAL", "Additional Test Case"
        HIDDEN = "HIDDEN", "Hidden Grading"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    programming_question = models.ForeignKey(
        ProgrammingQuestion,
        on_delete=models.CASCADE,
        related_name="test_cases",
    )
    is_public = models.BooleanField(default=False, db_index=True, help_text="Public sample test case visible to student vs non-sample case")
    visibility_scope = models.CharField(
        max_length=20,
        choices=VisibilityScope.choices,
        default=VisibilityScope.HIDDEN,
        db_index=True,
        help_text="Distinguishes SAMPLE, ADDITIONAL, and HIDDEN evaluation cases",
    )
    comparison_mode = models.CharField(
        max_length=32,
        default="INHERIT",
        help_text="Output comparison mode override: INHERIT, EXACT, TRIMMED, or WHITESPACE_NORMALIZED",
    )
    input_text = models.TextField(blank=True, default="", help_text="Standard input provided to student program")
    expected_output = models.TextField(help_text="Expected standard output to match")
    marks_weightage = models.FloatField(default=1.0, help_text="Score weightage for passing this test case")
    explanation = models.TextField(blank=True, default="", help_text="Explanation for sample test cases")
    order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True, db_index=True, help_text="Active test case vs retired/archived case preserving evaluation history")
    created_at = models.DateTimeField(auto_now_add=True)

    def save(self, *args, **kwargs):
        if self.visibility_scope == self.VisibilityScope.SAMPLE:
            self.is_public = True
        elif self.is_public and self.visibility_scope == self.VisibilityScope.HIDDEN:
            self.visibility_scope = self.VisibilityScope.SAMPLE
        super().save(*args, **kwargs)

    class Meta:
        ordering = ["order", "created_at"]

    def __str__(self):
        scope = "Public" if self.is_public else "Hidden"
        return f"{scope} Test Case for {self.programming_question.question.prompt[:30]}"


class CodeSubmission(models.Model):
    """
    Tracks candidate code submissions persisted during attempts.
    Supports both legacy test-case evaluation records and the browser-first
    submission + administrator manual review workflow.
    """
    class Verdict(models.TextChoices):
        PENDING = "PENDING", "Pending Execution"
        ACCEPTED = "ACCEPTED", "Accepted"
        WRONG_ANSWER = "WRONG_ANSWER", "Wrong Answer"
        COMPILATION_ERROR = "COMPILATION_ERROR", "Compilation Error"
        RUNTIME_ERROR = "RUNTIME_ERROR", "Runtime Error"
        TIME_LIMIT_EXCEEDED = "TIME_LIMIT_EXCEEDED", "Time Limit Exceeded"
        MEMORY_LIMIT_EXCEEDED = "MEMORY_LIMIT_EXCEEDED", "Memory Limit Exceeded"
        INTERNAL_ERROR = "INTERNAL_ERROR", "Internal Error"

    class ReviewStatus(models.TextChoices):
        PENDING_REVIEW = "PENDING_REVIEW", "Pending Review"
        UNDER_REVIEW = "UNDER_REVIEW", "Under Review"
        EVALUATION_IN_PROGRESS = "EVALUATION_IN_PROGRESS", "Evaluation In Progress"
        AUTO_BROWSER_EVALUATED = "AUTO_BROWSER_EVALUATED", "Automatically Evaluated"
        EVALUATION_FAILED = "EVALUATION_FAILED", "Evaluation Failed"
        MANUALLY_ACCEPTED = "MANUALLY_ACCEPTED", "Manually Accepted"
        MANUALLY_REJECTED = "MANUALLY_REJECTED", "Manually Rejected"
        MANUALLY_SCORED = "MANUALLY_SCORED", "Manually Scored"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    attempt = models.ForeignKey(
        AssessmentAttempt,
        on_delete=models.CASCADE,
        related_name="code_submissions",
    )
    candidate = models.ForeignKey(
        Candidate,
        on_delete=models.CASCADE,
        related_name="code_submissions",
    )
    programming_question = models.ForeignKey(
        ProgrammingQuestion,
        on_delete=models.PROTECT,
        related_name="submissions",
    )
    language = models.CharField(max_length=50, help_text="e.g. python, java")
    source_code = models.TextField()
    submission_sequence = models.PositiveIntegerField(
        default=1,
        help_text="Monotonic sequence number for this attempt and question",
    )
    engine_version = models.CharField(
        max_length=80,
        blank=True,
        default="",
        help_text="Browser WASM execution/evaluation engine version identifier",
    )
    verdict = models.CharField(max_length=30, choices=Verdict.choices, default=Verdict.PENDING, db_index=True)
    review_status = models.CharField(
        max_length=30,
        choices=ReviewStatus.choices,
        default=ReviewStatus.PENDING_REVIEW,
        db_index=True,
    )
    score_awarded = models.FloatField(default=0.0)
    max_marks = models.FloatField(default=1.0)
    total_test_cases = models.PositiveIntegerField(default=0)
    passed_test_cases = models.PositiveIntegerField(default=0)
    execution_time_ms = models.FloatField(default=0.0)
    memory_used_kb = models.PositiveIntegerField(default=0)
    compile_output = models.TextField(blank=True, default="")
    evaluation_summary = models.JSONField(
        default=dict,
        blank=True,
        help_text="Structured browser test evaluation summary (non-authoritative; client-side browsers can be manipulated)",
    )
    browser_execution_metadata = models.JSONField(
        default=dict,
        blank=True,
        help_text="Untrusted non-authoritative browser preliminary run telemetry",
    )
    reviewed_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="reviewed_code_submissions",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_notes = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["attempt", "programming_question", "-submission_sequence"], name="codesub_att_pq_seq_idx"),
            models.Index(fields=["attempt", "review_status"], name="codesub_att_revstat_idx"),
        ]

    def __str__(self):
        return f"Submission by {self.candidate.full_name} ({self.language}): {self.verdict} ({self.score_awarded} pts)"


class CodeTestResult(models.Model):
    """
    Detailed execution result of a single test case within a submission.
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    submission = models.ForeignKey(
        CodeSubmission,
        on_delete=models.CASCADE,
        related_name="test_results",
    )
    test_case = models.ForeignKey(
        ProgrammingTestCase,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="results",
    )
    snapshot_test_case_id = models.CharField(
        max_length=100,
        blank=True,
        default="",
        help_text="Frozen snapshot test case ID when graded from AttemptQuestionSnapshot",
    )
    status = models.CharField(max_length=30, choices=CodeSubmission.Verdict.choices)
    actual_output = models.TextField(blank=True, default="")
    error_message = models.TextField(blank=True, default="")
    execution_time_ms = models.FloatField(default=0.0)
    memory_used_kb = models.PositiveIntegerField(default=0)
    passed = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]

    def __str__(self):
        tc_ref = self.snapshot_test_case_id or (str(self.test_case_id) if self.test_case_id else "unknown")
        return f"Result for {tc_ref}: {'PASS' if self.passed else 'FAIL'}"


# =============================================================================
# CSL SENTINEL — AI-ASSISTED EXAMINATION INTEGRITY MODELS
# =============================================================================

class ProctoringSession(models.Model):
    """
    Primary security session tracking the multi-layered proctoring lifecycle
    for an assessment attempt.
    """
    class SessionStatus(models.TextChoices):
        INITIALIZING = "INITIALIZING", "Initializing"
        ACTIVE = "ACTIVE", "Active"
        SUSPENDED = "SUSPENDED", "Suspended"
        COMPLETED = "COMPLETED", "Completed"
        TERMINATED_VIOLATION = "TERMINATED_VIOLATION", "Terminated (Violation)"

    class CameraStatus(models.TextChoices):
        PENDING = "PENDING", "Pending"
        INITIALIZING = "INITIALIZING", "Initializing"
        ACTIVE = "ACTIVE", "Active"
        DISCONNECTED = "DISCONNECTED", "Disconnected"
        ERROR = "ERROR", "Hardware Error"

    class FaceCalibrationStatus(models.TextChoices):
        PENDING = "PENDING", "Pending"
        IN_PROGRESS = "IN_PROGRESS", "In Progress"
        COMPLETED = "COMPLETED", "Completed"
        FAILED = "FAILED", "Failed"
        SKIPPED_BY_ADMIN = "SKIPPED_BY_ADMIN", "Skipped by Administrator"

    class ScreenShareStatus(models.TextChoices):
        PENDING = "PENDING", "Pending"
        INITIALIZING = "INITIALIZING", "Initializing"
        ACTIVE = "ACTIVE", "Active"
        INTERRUPTED = "INTERRUPTED", "Interrupted"
        STOPPED = "STOPPED", "Stopped"

    class BrowserMonitoringStatus(models.TextChoices):
        PENDING = "PENDING", "Pending"
        ACTIVE = "ACTIVE", "Active"
        SUSPENDED = "SUSPENDED", "Suspended"

    class RiskLevel(models.TextChoices):
        LOW = "LOW", "Low Risk"
        MEDIUM = "MEDIUM", "Medium Risk"
        HIGH = "HIGH", "High Risk"
        CRITICAL = "CRITICAL", "Critical Risk"

    class ReviewStatus(models.TextChoices):
        PENDING = "PENDING", "Pending Review"
        CLEARED = "CLEARED", "Cleared"
        NEEDS_REVIEW = "NEEDS_REVIEW", "Needs Review"
        CONFIRMED_VIOLATION = "CONFIRMED_VIOLATION", "Confirmed Violation"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    assessment_session = models.OneToOneField(
        AssessmentAttempt,
        on_delete=models.CASCADE,
        related_name="proctoring_session",
    )
    student = models.ForeignKey(
        Candidate,
        on_delete=models.CASCADE,
        related_name="proctoring_sessions",
    )
    assessment = models.ForeignKey(
        Assessment,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="proctoring_sessions",
    )

    status = models.CharField(
        max_length=30,
        choices=SessionStatus.choices,
        default=SessionStatus.INITIALIZING,
        db_index=True,
    )
    camera_status = models.CharField(
        max_length=30,
        choices=CameraStatus.choices,
        default=CameraStatus.PENDING,
    )
    face_calibration_status = models.CharField(
        max_length=30,
        choices=FaceCalibrationStatus.choices,
        default=FaceCalibrationStatus.PENDING,
    )
    screen_share_status = models.CharField(
        max_length=30,
        choices=ScreenShareStatus.choices,
        default=ScreenShareStatus.PENDING,
    )
    browser_monitoring_status = models.CharField(
        max_length=30,
        choices=BrowserMonitoringStatus.choices,
        default=BrowserMonitoringStatus.PENDING,
    )

    started_at = models.DateTimeField(null=True, blank=True)
    ended_at = models.DateTimeField(null=True, blank=True)

    # Risk scoring & explanation
    risk_score = models.PositiveIntegerField(
        default=0,
        help_text="Calculated explainable risk score (0-100)",
    )
    risk_level = models.CharField(
        max_length=20,
        choices=RiskLevel.choices,
        default=RiskLevel.LOW,
        db_index=True,
    )
    risk_breakdown = models.JSONField(
        default=dict,
        blank=True,
        help_text="Explainable factor weights and infraction counts",
    )

    # Administrator review workflow
    review_status = models.CharField(
        max_length=30,
        choices=ReviewStatus.choices,
        default=ReviewStatus.PENDING,
        db_index=True,
    )
    review_notes = models.TextField(blank=True, default="")
    reviewed_by = models.ForeignKey(
        "users.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="reviewed_proctoring_sessions",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    is_simulation = models.BooleanField(
        default=False,
        db_index=True,
        help_text="Isolation guard mirroring attempt/candidate simulation flag",
    )

    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["status", "risk_level"]),
            models.Index(fields=["review_status", "risk_score"]),
        ]

    def __str__(self):
        return f"ProctoringSession {self.id} ({self.student.full_name} - {self.status})"

    def recalculate_risk_score(self):
        """
        Calculates an explainable risk indicator based on verified proctoring events.
        Does not automatically disqualify candidates; serves as an administrative prioritization signal.
        """
        weights = {
            ProctoringEvent.EventType.FACE_NOT_DETECTED: 15,
            ProctoringEvent.EventType.MULTIPLE_FACES_DETECTED: 30,
            ProctoringEvent.EventType.HEAD_ORIENTATION_DEVIATION: 10,
            ProctoringEvent.EventType.SCREEN_SHARE_STOPPED: 35,
            ProctoringEvent.EventType.SCREEN_SHARE_INTERRUPTED: 20,
            ProctoringEvent.EventType.TAB_SWITCHED: 15,
            ProctoringEvent.EventType.FULLSCREEN_EXITED: 10,
            ProctoringEvent.EventType.CLIPBOARD_PASTE_ATTEMPT: 15,
            ProctoringEvent.EventType.PAGE_UNLOAD_ATTEMPT: 25,
            ProctoringEvent.EventType.DEVTOOLS_DETECTED: 35,
        }
        breakdown = {}
        total = 0
        from django.db.models import Count
        counts = (
            self.events.values("event_type")
            .annotate(count=Count("id"))
            .order_by("event_type")
        )
        for item in counts:
            ev_type = item["event_type"]
            c = item["count"]
            w = weights.get(ev_type, 0)
            score_pts = min(w * c, w * 3)  # capped per event category
            total += score_pts
            breakdown[ev_type] = {
                "count": c,
                "weight": w,
                "contribution": score_pts,
            }

        self.risk_score = min(100, total)
        if self.risk_score >= 70:
            self.risk_level = self.RiskLevel.CRITICAL
        elif self.risk_score >= 40:
            self.risk_level = self.RiskLevel.HIGH
        elif self.risk_score >= 20:
            self.risk_level = self.RiskLevel.MEDIUM
        else:
            self.risk_level = self.RiskLevel.LOW
        self.risk_breakdown = breakdown
        self.save(update_fields=["risk_score", "risk_level", "risk_breakdown", "updated_at"])
        return self.risk_score


class ProctoringCalibration(models.Model):
    """
    Stores facial landmark baseline orientation and 6-direction calibration results
    using MediaPipe Face Landmarker.
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    proctoring_session = models.OneToOneField(
        ProctoringSession,
        on_delete=models.CASCADE,
        related_name="calibration",
    )
    baseline_orientation = models.JSONField(
        default=dict,
        blank=True,
        help_text="Baseline yaw, pitch, roll in degrees and confidence score",
    )
    calibration_results = models.JSONField(
        default=list,
        blank=True,
        help_text="Detailed pose verification array (straight, left, right, up, down, center)",
    )
    calibration_completed = models.BooleanField(default=False)
    calibrated_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"Calibration for {self.proctoring_session_id} ({'Completed' if self.calibration_completed else 'Pending'})"


class ProctoringEvent(models.Model):
    """
    Fine-grained, timestamped examination integrity telemetry event.
    """
    class EventType(models.TextChoices):
        # Face & Head Pose
        FACE_NOT_DETECTED = "FACE_NOT_DETECTED", "Face Not Detected"
        MULTIPLE_FACES_DETECTED = "MULTIPLE_FACES_DETECTED", "Multiple Faces Detected"
        HEAD_ORIENTATION_DEVIATION = "HEAD_ORIENTATION_DEVIATION", "Head Orientation Deviation"
        FACE_DETECTED = "FACE_DETECTED", "Face Detected"
        # Camera
        CAMERA_DISCONNECTED = "CAMERA_DISCONNECTED", "Camera Disconnected"
        CAMERA_RECONNECTED = "CAMERA_RECONNECTED", "Camera Reconnected"
        # Screen Share
        SCREEN_SHARE_STARTED = "SCREEN_SHARE_STARTED", "Screen Share Started"
        SCREEN_SHARE_STOPPED = "SCREEN_SHARE_STOPPED", "Screen Share Stopped"
        SCREEN_SHARE_INTERRUPTED = "SCREEN_SHARE_INTERRUPTED", "Screen Share Interrupted"
        SCREEN_SHARE_RESTORED = "SCREEN_SHARE_RESTORED", "Screen Share Restored"
        # Browser Activity
        TAB_SWITCHED = "TAB_SWITCHED", "Tab Switched (Hidden)"
        TAB_RETURNED = "TAB_RETURNED", "Tab Returned (Visible)"
        WINDOW_UNFOCUSED = "WINDOW_UNFOCUSED", "Window Unfocused (Blur)"
        WINDOW_FOCUSED = "WINDOW_FOCUSED", "Window Focused"
        FULLSCREEN_EXITED = "FULLSCREEN_EXITED", "Fullscreen Exited"
        FULLSCREEN_RESTORED = "FULLSCREEN_RESTORED", "Fullscreen Restored"
        PAGE_UNLOAD_ATTEMPT = "PAGE_UNLOAD_ATTEMPT", "Page Unload Attempt"
        # Coding Playground
        CLIPBOARD_PASTE_ATTEMPT = "CLIPBOARD_PASTE_ATTEMPT", "Clipboard Paste Blocked"
        DEVTOOLS_DETECTED = "DEVTOOLS_DETECTED", "DevTools / Inspection Detected"
        # Lifecycle
        SESSION_INITIALIZED = "SESSION_INITIALIZED", "Session Initialized"
        SESSION_TERMINATED = "SESSION_TERMINATED", "Session Terminated"
        PROCTORING_AUTO_SUBMITTED = "PROCTORING_AUTO_SUBMITTED", "Assessment Auto-Submitted"

    class Severity(models.TextChoices):
        INFO = "INFO", "Informational"
        WARNING = "WARNING", "Warning"
        CRITICAL = "CRITICAL", "Critical / High Risk"

    class ReviewStatus(models.TextChoices):
        PENDING = "PENDING", "Pending Review"
        ACKNOWLEDGED = "ACKNOWLEDGED", "Acknowledged"
        CLEARED = "CLEARED", "Cleared"
        CONFIRMED = "CONFIRMED", "Confirmed Violation"

    id = models.BigAutoField(primary_key=True)
    proctoring_session = models.ForeignKey(
        ProctoringSession,
        on_delete=models.CASCADE,
        related_name="events",
    )
    event_type = models.CharField(
        max_length=60,
        choices=EventType.choices,
        db_index=True,
    )
    severity = models.CharField(
        max_length=20,
        choices=Severity.choices,
        default=Severity.INFO,
        db_index=True,
    )
    timestamp = models.DateTimeField(default=timezone.now)
    event_id = models.CharField(
        max_length=100,
        blank=True,
        default="",
        db_index=True,
        help_text="Client deduplication ID",
    )
    metadata = models.JSONField(default=dict, blank=True)
    auto_action_taken = models.CharField(max_length=40, blank=True, default="")
    review_status = models.CharField(
        max_length=24,
        choices=ReviewStatus.choices,
        default=ReviewStatus.PENDING,
        db_index=True,
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="reviewed_proctoring_events",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["proctoring_session", "event_type"]),
            models.Index(fields=["proctoring_session", "event_id"]),
            models.Index(fields=["proctoring_session", "created_at"], name="procevt_sess_created_idx"),
            models.Index(fields=["severity", "created_at"]),
        ]

    def __str__(self):
        return f"{self.proctoring_session_id}: {self.event_type} [{self.severity}]"


class ProctoringEvidence(models.Model):
    """
    Cryptographically referenced snapshot evidence associated with proctoring sessions.
    Stores file keys in S3/Neon or relative local paths.
    """
    class EvidenceType(models.TextChoices):
        WEBCAM_SNAPSHOT = "WEBCAM_SNAPSHOT", "Webcam Snapshot"
        SCREEN_SNAPSHOT = "SCREEN_SNAPSHOT", "Screen Snapshot"
        CALIBRATION_FRAME = "CALIBRATION_FRAME", "Calibration Baseline Frame"

    class StorageType(models.TextChoices):
        S3 = "S3", "Neon / S3 Storage"
        LOCAL = "LOCAL", "Local File Storage"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    proctoring_session = models.ForeignKey(
        ProctoringSession,
        on_delete=models.CASCADE,
        related_name="evidences",
    )
    related_event = models.ForeignKey(
        ProctoringEvent,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="evidences",
    )
    evidence_type = models.CharField(
        max_length=40,
        choices=EvidenceType.choices,
        default=EvidenceType.WEBCAM_SNAPSHOT,
    )
    storage_path = models.CharField(
        max_length=500,
        help_text="S3 key or relative media storage path",
    )
    storage_type = models.CharField(
        max_length=20,
        choices=StorageType.choices,
        default=StorageType.LOCAL,
    )
    captured_at = models.DateTimeField(default=timezone.now)
    metadata = models.JSONField(
        default=dict,
        blank=True,
        help_text="Snapshot metadata (e.g. detected face count, estimated yaw/pitch)",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-captured_at"]
        indexes = [
            models.Index(fields=["proctoring_session", "captured_at"]),
        ]

    def __str__(self):
        return f"Evidence {self.id} for {self.proctoring_session_id} ({self.evidence_type})"


