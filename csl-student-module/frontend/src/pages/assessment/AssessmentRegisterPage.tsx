import { useState, useEffect, useCallback, useRef, type FormEvent, type ClipboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import {
  registerCandidate,
  candidateLogin,
  getStudentColleges,
  getCollegeDepartments,
  getDepartmentSections,
  getCandidateAssessments,
  recoverStudentAttempt,
  requestInstitutionAddition,
  resolveAccessCode,
  type RegistrationPayload,
  type CollegeOption,
  type DepartmentOption,
  type CollegeSectionOption,
  type CandidateAssessmentItem,
  type RegisterResponse,
} from '../../api/assessment';
import cslTypographyLogo from '../../assets/CSL-TYPOGRAPHY.png';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  Code2Icon,
  CollegesIcon,
  IntegrityIcon,
  LogInIcon,
  MailIcon,
  PerformanceChartIcon,
  PhoneIcon,
  RepeatIcon,
  RotateCcwIcon,
  SearchIcon,
  TargetIcon,
  TicketIcon,
  UserPlusIcon,
} from '../../components/common/Icons';

function validateFullName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Please enter your full name.';
  if (trimmed.length < 2) return 'Full name must be at least 2 characters.';
  if (trimmed.length > 50) return 'Full name cannot exceed 50 characters.';
  if (!/^[A-Za-z]+(?:[ '-][A-Za-z]+)*$/.test(trimmed)) {
    return 'Enter a valid name using letters, spaces, hyphens, or apostrophes.';
  }
  return '';
}

function validateRegisterNumber(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Register / Roll Number is required.';
  if (trimmed.length < 2) return 'Register / Roll Number must be at least 2 characters.';
  if (trimmed.length > 25) return 'Register / Roll Number cannot exceed 25 characters.';
  if (!/^[A-Za-z0-9][A-Za-z0-9\s\-_/]*$/.test(trimmed)) {
    return 'Register / Roll Number must contain only letters, numbers, hyphens, slashes, or spaces.';
  }
  return '';
}

function validateEmail(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Student Email is required.';
  if (trimmed.length > 254) return 'Student Email cannot exceed 254 characters.';
  if (/\s/.test(trimmed)) return 'Student Email cannot contain spaces.';
  const emailPattern = /^[a-zA-Z0-9_\-\.\+]+@[a-zA-Z0-9\-\.]+\.[a-zA-Z0-9\-]+$/;
  if (!emailPattern.test(trimmed)) return 'Please enter a valid email address.';
  return '';
}

function validateCollege(collegeId?: number, college?: string): string {
  if (!collegeId && (!college || !college.trim())) {
    return 'Please select a college or institution from the list.';
  }
  return '';
}

export function sanitizeIndianMobileInput(raw: string): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits[2] || '')) {
    return digits.slice(2);
  }
  return digits.slice(0, 10);
}

export function validateIndianMobile(raw: string): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (!digits) return 'Please enter a valid 10-digit mobile number.';
  if (digits.length !== 10) {
    return 'Please enter a valid 10-digit mobile number.';
  }
  return '';
}

interface AssessmentRegisterPageProps {
  initialStep?: 'register' | 'select_assessment';
}

export function AssessmentRegisterPage({ initialStep }: AssessmentRegisterPageProps = {}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const driveParam = searchParams.get('drive') || '';
  const codeParam = searchParams.get('code') || '';
  const tokenParam = searchParams.get('token') || '';
  const assessmentParam = searchParams.get('assessment') || '';
  const collegeParam = searchParams.get('college') || searchParams.get('institution') || '';
  const collegeIdParam = searchParams.get('college_id') ? Number(searchParams.get('college_id')) : undefined;
  const tabParam = searchParams.get('tab');

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() =>
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1366, height: 768 }
  );
  useEffect(() => {
    const handleResize = () =>
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isDesktop = viewportSize.width >= 1024;
  const isTabletOrLarger = viewportSize.width >= 640;
  const isCompactDesktop = isDesktop && viewportSize.height <= 820;

  const [driveCode, setDriveCode] = useState(driveParam);
  const [accessCode] = useState(codeParam);
  const [inviteToken, setInviteToken] = useState(tokenParam);
  const [assessmentId] = useState(assessmentParam);
  const [resolvedInfo, setResolvedInfo] = useState<{ name?: string; type?: string; code?: string } | null>(null);
  const [eightDigitCode, setEightDigitCode] = useState(driveParam || codeParam || '');

  const [formData, setFormData] = useState<RegistrationPayload>({
    full_name: '',
    register_number: '',
    college: collegeParam || '',
    college_id: collegeIdParam,
    email: '',
    department: '',
    department_id: undefined,
    section_id: undefined,
    year_of_study: '3rd Year',
    phone_number: '',
  });

  // Colleges -> Departments -> Sections Hierarchy State
  const [colleges, setColleges] = useState<CollegeOption[]>([]);
  const [collegesLoading, setCollegesLoading] = useState<boolean>(true);
  const [collegeSearch, setCollegeSearch] = useState('');
  const [isCollegeDropdownOpen, setIsCollegeDropdownOpen] = useState(false);

  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [departmentsLoading, setDepartmentsLoading] = useState<boolean>(false);
  const [departmentsError, setDepartmentsError] = useState<string>('');

  const [sections, setSections] = useState<CollegeSectionOption[]>([]);
  const [sectionsLoading, setSectionsLoading] = useState<boolean>(false);
  const [sectionsError, setSectionsError] = useState<string>('');
  const deptReqIdRef = useRef<number>(0);
  const sectionReqIdRef = useRef<number>(0);

  const [error, setError] = useState<string>('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<boolean>(false);

  const resolvedInitialStep: 'register' | 'login' | 'recover' | 'select_assessment' | 'resume_attempt' | 'already_completed' =
    initialStep === 'select_assessment'
      ? 'select_assessment'
      : tabParam === 'login'
        ? 'login'
        : tabParam === 'recover'
          ? 'recover'
          : 'register';

  const [step, setStep] = useState<
    'register' | 'select_assessment' | 'resume_attempt' | 'already_completed' | 'recover' | 'login'
  >(resolvedInitialStep);

  // Returning Candidate Sign In State
  const [loginRegNumber, setLoginRegNumber] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState('');

  // Recover Session State
  const [recoveryRegNumber, setRecoveryRegNumber] = useState('');
  const [recoveryVerification, setRecoveryVerification] = useState('');
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState('');

  // Post-auth Assessment List / Resume State
  const [resumableAttempt, setResumableAttempt] = useState<RegisterResponse | null>(null);
  const [candidateInfo, setCandidateInfo] = useState<{
    id: string;
    full_name: string;
    register_number: string;
    college: string;
    department: string;
    section?: string;
    year_of_study: string;
  } | null>(null);
  const [candidateAssessments, setCandidateAssessments] = useState<CandidateAssessmentItem[]>([]);
  const [loadingAssessments, setLoadingAssessments] = useState<boolean>(false);

  // Institution Addition Request Modal
  const [showRequestCollegeModal, setShowRequestCollegeModal] = useState(false);
  const [requestCollegeForm, setRequestCollegeForm] = useState({
    institution_name: '',
    city: '',
    state: '',
  });
  const [submittingCollegeRequest, setSubmittingCollegeRequest] = useState(false);
  const [collegeRequestSuccess, setCollegeRequestSuccess] = useState('');
  const [collegeRequestError, setCollegeRequestError] = useState('');

  useEffect(() => {
    if (initialStep === 'select_assessment') {
      setStep('select_assessment');
    }
  }, [initialStep]);

  // Hydrate /assessment/select directly on page refresh if token exists
  const loadEligibleAssessments = useCallback(
    async (overrideDriveCode?: string) => {
      setLoadingAssessments(true);
      try {
        const activeCode =
          overrideDriveCode !== undefined
            ? overrideDriveCode
            : eightDigitCode.trim() || driveCode.trim() || undefined;
        const resp = await getCandidateAssessments(activeCode || undefined);
        setCandidateInfo(resp.candidate);
        setCandidateAssessments(resp.assessments);

        const openAssessments = resp.assessments.filter((a) => a.user_can_attempt);
        if (resp.assessments.length === 1 && openAssessments.length === 1 && step !== 'select_assessment') {
          const single = openAssessments[0];
          sessionStorage.setItem('csl_assessment_id', single.id);
          navigate(`/assessment/instructions?assessment=${single.id}`);
          return;
        }

        setStep('select_assessment');
        navigate('/assessment/select');
      } catch (err: unknown) {
        if (axios.isAxiosError(err) && err.response?.status === 401) {
          navigate('/assessment/register', { replace: true });
          setStep('register');
        } else {
          navigate('/assessment/instructions');
        }
      } finally {
        setLoadingAssessments(false);
      }
    },
    [driveCode, eightDigitCode, navigate, step]
  );

  useEffect(() => {
    if (step === 'select_assessment' && candidateAssessments.length === 0 && !loadingAssessments) {
      const token =
        sessionStorage.getItem('csl_assessment_token') ||
        localStorage.getItem('csl_assessment_token');
      if (!token) {
        navigate('/assessment/register', { replace: true });
        setStep('register');
        return;
      }
      setLoadingAssessments(true);
      getCandidateAssessments()
        .then((resp) => {
          setCandidateInfo(resp.candidate);
          setCandidateAssessments(resp.assessments);
        })
        .catch(() => {
          navigate('/assessment/register', { replace: true });
          setStep('register');
        })
        .finally(() => setLoadingAssessments(false));
    }
  }, [step, candidateAssessments.length, loadingAssessments, navigate]);

  // Resolve initial Drive or Access Code if launched via URL query param
  useEffect(() => {
    const initialCode = codeParam || driveParam;
    if (!initialCode) return;
    resolveAccessCode(initialCode)
      .then((res: any) => {
        if (res.valid || res.type) {
          setResolvedInfo({
            name: res.name || res.title || res.drive_name || res.assessment_title,
            type: res.type,
            code: res.code || res.drive_code || res.assessment_code,
          });
          if (res.type === 'DRIVE' || res.type === 'DRIVE_INVITATION') {
            setDriveCode(res.drive?.code || res.drive_code || res.code);
            if (res.eight_digit_code) {
              setEightDigitCode(res.eight_digit_code);
            }
          }
          if (res.invite_token) {
            setInviteToken(res.invite_token);
          }
          if (res.eligible_colleges && res.eligible_colleges.length === 1) {
            const single = res.eligible_colleges[0];
            setFormData((prev) => ({
              ...prev,
              college_id: single.id,
              college: single.name,
            }));
          }
        }
      })
      .catch(() => {
        // Ignore silent invalid query param
      });
  }, [codeParam, driveParam]);

  // Fetch active colleges
  useEffect(() => {
    let isMounted = true;
    setCollegesLoading(true);
    const targetCode = driveParam || codeParam;
    getStudentColleges(targetCode ? { drive_code: targetCode } : undefined)
      .then((data) => {
        if (!isMounted) return;
        const list = Array.isArray(data) ? data : [];
        setColleges(list);

        const prefillId = collegeIdParam || formData.college_id;
        const prefillName = collegeParam || formData.college;
        if (prefillId) {
          const matched = list.find((c: CollegeOption) => c.id === prefillId);
          if (matched) {
            setFormData((prev) => ({ ...prev, college_id: matched.id, college: matched.name }));
          }
        } else if (prefillName) {
          const matched = list.find(
            (c: CollegeOption) =>
              c.name.toLowerCase() === prefillName.toLowerCase() ||
              c.code.toLowerCase() === prefillName.toLowerCase()
          );
          if (matched) {
            setFormData((prev) => ({ ...prev, college_id: matched.id, college: matched.name }));
          } else {
            setFormData((prev) => ({ ...prev, college: prefillName }));
          }
        }
      })
      .catch((err) => {
        console.error('Failed to load active colleges:', err);
      })
      .finally(() => {
        if (isMounted) setCollegesLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [codeParam, driveParam]);

  // Dependent Department Dropdown: Load whenever college_id changes (stale-response guarded)
  useEffect(() => {
    let active = true;
    const reqId = ++deptReqIdRef.current;
    sectionReqIdRef.current += 1;
    if (!formData.college_id) {
      setDepartments([]);
      setSections([]);
      setDepartmentsLoading(false);
      setSectionsLoading(false);
      setDepartmentsError('');
      setSectionsError('');
      return;
    }
    setDepartmentsLoading(true);
    setDepartmentsError('');
    setDepartments([]);
    setSections([]);
    setSectionsError('');
    getCollegeDepartments(formData.college_id)
      .then((list) => {
        if (!active || reqId !== deptReqIdRef.current) return;
        setDepartments(list);
      })
      .catch(() => {
        if (!active || reqId !== deptReqIdRef.current) return;
        setDepartments([]);
        setDepartmentsError('Could not load departments for the selected institution.');
      })
      .finally(() => {
        if (active && reqId === deptReqIdRef.current) setDepartmentsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [formData.college_id]);

  // Dependent Section Dropdown: Load whenever department_id changes (stale-response guarded)
  useEffect(() => {
    let active = true;
    const reqId = ++sectionReqIdRef.current;
    if (!formData.department_id) {
      setSections([]);
      setSectionsLoading(false);
      setSectionsError('');
      return;
    }
    setSectionsLoading(true);
    setSectionsError('');
    setSections([]);
    getDepartmentSections(formData.department_id)
      .then((list) => {
        if (!active || reqId !== sectionReqIdRef.current) return;
        setSections(list);
      })
      .catch(() => {
        if (!active || reqId !== sectionReqIdRef.current) return;
        setSections([]);
        setSectionsError('Could not load sections for the selected department.');
      })
      .finally(() => {
        if (active && reqId === sectionReqIdRef.current) setSectionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [formData.department_id]);

  const clearFieldError = (name: string) => {
    setFieldErrors((prev) => {
      if (!prev[name]) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    });
  };

  const handleBlur = (field: keyof RegistrationPayload | 'college_id') => {
    let err = '';
    switch (field) {
      case 'full_name':
        err = validateFullName(formData.full_name);
        break;
      case 'register_number':
        err = validateRegisterNumber(formData.register_number);
        break;
      case 'college_id':
      case 'college':
        err = validateCollege(formData.college_id, formData.college);
        break;
      case 'email':
        err = validateEmail(formData.email);
        break;
      case 'department_id':
      case 'department':
        if (departments.length > 0 && !formData.department_id) {
          err = 'Please select a Department.';
        } else if (departments.length === 0 && (!formData.department || formData.department.trim().length < 2)) {
          err = 'Please enter a Department.';
        }
        break;
      case 'year_of_study':
        if (!formData.year_of_study || !formData.year_of_study.trim()) {
          err = 'Please select your Year of Study.';
        }
        break;
      case 'section_id':
        if (sections.length > 0 && !formData.section_id) {
          err = 'Please select your section.';
        }
        break;
      case 'phone_number':
        err = validateIndianMobile(formData.phone_number);
        break;
    }
    setFieldErrors((prev) => {
      const next = { ...prev };
      if (err) next[field] = err;
      else delete next[field];
      return next;
    });
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    if (name === 'phone_number') {
      const cleaned = sanitizeIndianMobileInput(value);
      setFormData((prev) => ({ ...prev, phone_number: cleaned }));
    } else if (name === 'department_id') {
      const deptId = value ? Number(value) : undefined;
      const matchedDept = departments.find((d) => d.id === deptId);
      setFormData((prev) => ({
        ...prev,
        department_id: deptId,
        department: matchedDept ? matchedDept.name : '',
        section_id: undefined,
      }));
      clearFieldError('department_id');
      clearFieldError('department');
      clearFieldError('section_id');
    } else if (name === 'section_id') {
      const secId = value ? Number(value) : undefined;
      setFormData((prev) => ({ ...prev, section_id: secId }));
      clearFieldError('section_id');
    } else {
      setFormData((prev) => ({ ...prev, [name]: value }));
    }

    clearFieldError(name);
    if (error) setError('');
  };

  const handlePhonePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text');
    const cleaned = sanitizeIndianMobileInput(pasted);
    setFormData((prev) => ({ ...prev, phone_number: cleaned }));
    clearFieldError('phone_number');
  };

  const handleSelectCollege = (col: CollegeOption) => {
    setFormData((prev) => ({
      ...prev,
      college_id: col.id,
      college: col.name,
      department_id: undefined,
      department: '',
      section_id: undefined,
    }));
    setCollegeSearch('');
    setIsCollegeDropdownOpen(false);
    clearFieldError('college_id');
    clearFieldError('college');
    clearFieldError('department_id');
    clearFieldError('department');
    clearFieldError('section_id');
  };

  const handleClearCollege = () => {
    setFormData((prev) => ({
      ...prev,
      college_id: undefined,
      college: '',
      department_id: undefined,
      department: '',
      section_id: undefined,
    }));
    setDepartments([]);
    setSections([]);
    setCollegeSearch('');
  };

  const handleSubmitCollegeRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requestCollegeForm.institution_name.trim()) {
      setCollegeRequestError('Institution name is required.');
      return;
    }
    try {
      setSubmittingCollegeRequest(true);
      setCollegeRequestError('');
      const res = await requestInstitutionAddition({
        institution_name: requestCollegeForm.institution_name.trim(),
        email: formData.email,
        city: requestCollegeForm.city.trim(),
        state: requestCollegeForm.state.trim(),
      });
      setCollegeRequestSuccess(res.message);
      setRequestCollegeForm({ institution_name: '', city: '', state: '' });
    } catch (err: unknown) {
      setCollegeRequestError(err instanceof Error ? err.message : 'Failed to submit institution request.');
    } finally {
      setSubmittingCollegeRequest(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setError('');

    const errors: Record<string, string> = {};
    const nameErr = validateFullName(formData.full_name);
    if (nameErr) errors.full_name = nameErr;

    const regErr = validateRegisterNumber(formData.register_number);
    if (regErr) errors.register_number = regErr;

    const colErr = validateCollege(formData.college_id, formData.college);
    if (colErr) errors.college_id = colErr;

    const emailErr = validateEmail(formData.email);
    if (emailErr) errors.email = emailErr;

    if (departments.length > 0) {
      if (!formData.department_id) {
        errors.department_id = 'Please select a Department.';
      }
    } else if (!formData.department || formData.department.trim().length < 2) {
      errors.department = 'Please enter a Department.';
    }

    if (!formData.year_of_study || !formData.year_of_study.trim()) {
      errors.year_of_study = 'Please select your Year of Study.';
    }

    if (sections.length > 0 && !formData.section_id) {
      errors.section_id = 'Please select your section.';
    }

    const phoneErr = validateIndianMobile(formData.phone_number);
    if (phoneErr) errors.phone_number = phoneErr;

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setFieldErrors({});
    setLoading(true);

    if (eightDigitCode.trim() && eightDigitCode.trim().length < 4) {
      setError('Please enter a valid Drive or Event Access Code, or leave it blank for open assessments.');
      setLoading(false);
      return;
    }

    const payload: RegistrationPayload = {
      full_name: formData.full_name.trim(),
      register_number: formData.register_number.trim(),
      college: formData.college ? formData.college.trim() : '',
      college_id: formData.college_id,
      email: formData.email.trim(),
      department: (formData.department || '').trim(),
      department_id: formData.department_id,
      section_id: formData.section_id,
      year_of_study: formData.year_of_study,
      phone_number: sanitizeIndianMobileInput(formData.phone_number),
      drive_code: eightDigitCode.trim() || driveCode.trim() || undefined,
      access_code: accessCode || undefined,
      invite_token: inviteToken || undefined,
      assessment_id: assessmentId || undefined,
    };

    try {
      const res = await registerCandidate(payload);
      if (res.is_active_attempt && res.attempt_id) {
        setResumableAttempt(res);
        setStep('resume_attempt');
        return;
      }
      if (res.already_completed && res.attempt_id) {
        setResumableAttempt(res);
        setStep('already_completed');
        return;
      }

      await loadEligibleAssessments((eightDigitCode.trim() || driveCode.trim()) || undefined);
    } catch (err: unknown) {
      if (axios.isAxiosError(err) && err.response) {
        const data = err.response.data;
        if (typeof data === 'object' && data !== null) {
          const newFieldErrors: Record<string, string> = {};
          let generalMsg = '';
          for (const key of Object.keys(data)) {
            const val = (data as Record<string, unknown>)[key];
            const msg = Array.isArray(val) ? String(val[0]) : String(val);
            if (key in formData || ['college_id', 'department_id', 'section_id'].includes(key)) {
              newFieldErrors[key] = msg;
            } else {
              generalMsg = msg;
            }
          }
          setFieldErrors(newFieldErrors);
          if (generalMsg) setError(generalMsg);
        } else {
          setError('Registration failed. Please check your information.');
        }
      } else {
        setError('Network error. Unable to connect to server. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoginError('');
    if (!loginRegNumber.trim()) {
      setLoginError('Register / Roll Number is required.');
      return;
    }
    if (!loginEmail.trim()) {
      setLoginError('Registered College Email is required.');
      return;
    }
    const emailErr = validateEmail(loginEmail);
    if (emailErr) {
      setLoginError(emailErr);
      return;
    }
    setLoginLoading(true);
    try {
      const res = await candidateLogin({
        register_number: loginRegNumber.trim(),
        email: loginEmail.trim(),
        drive_code: driveParam || undefined,
        assessment_id: assessmentParam || undefined,
      });
      const activeId = res.active_attempt_id || res.active_attempt?.id;
      if (activeId) {
        sessionStorage.setItem('csl_attempt_id', activeId);
        navigate(`/assessment/exam/${activeId}`);
        return;
      }
      await loadEligibleAssessments(driveParam || undefined);
    } catch (err: any) {
      const msg =
        err?.response?.data?.detail ||
        err?.response?.data?.error ||
        'The Register / Roll Number and Registered College Email do not match our records.';
      setLoginError(msg);
    } finally {
      setLoginLoading(false);
    }
  };

  const handleRecoverySubmit = async (e: FormEvent) => {
    e.preventDefault();
    setRecoveryError('');
    if (!recoveryRegNumber.trim()) {
      setRecoveryError('Register / Roll Number is required.');
      return;
    }
    if (!recoveryVerification.trim()) {
      setRecoveryError('Verification Email or Phone is required.');
      return;
    }
    setRecoveryLoading(true);
    try {
      const res = await recoverStudentAttempt({
        register_number: recoveryRegNumber.trim(),
        verification_factor: recoveryVerification.trim(),
      });
      if (!res.attempt_id) {
        setRecoveryError('Recovered session did not include a valid attempt identifier.');
        return;
      }
      navigate(`/assessment/exam/${res.attempt_id}`);
    } catch (err: any) {
      const msg =
        err?.response?.data?.detail ||
        err?.response?.data?.error ||
        'The verification details do not match this Register / Roll Number.';
      setRecoveryError(msg);
    } finally {
      setRecoveryLoading(false);
    }
  };

  const handleSelectAssessment = (assessment: CandidateAssessmentItem) => {
    sessionStorage.setItem('csl_assessment_id', assessment.id);
    navigate(`/assessment/instructions?assessment=${assessment.id}`);
  };

  // Consistent Input & Select Styles (Compact 40px height to guarantee single-viewport desktop fit)
  const getInputStyle = (hasError?: boolean): React.CSSProperties => ({
    width: '100%',
    height: '40px',
    padding: '0 11px',
    borderRadius: '8px',
    border: hasError ? '1.5px solid #DC2626' : '1px solid #CBD5E1',
    fontSize: '13.5px',
    color: '#0F172A',
    backgroundColor: '#FFFFFF',
    boxSizing: 'border-box',
    outlineColor: '#0D52D6',
    lineHeight: '38px',
  });

  const labelStyle: React.CSSProperties = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    fontSize: '12px',
    fontWeight: 700,
    color: '#334155',
    marginBottom: '4px',
    minHeight: '16px',
    gap: '6px',
  };

  const fieldErrStyle: React.CSSProperties = {
    color: '#DC2626',
    fontSize: '11px',
    marginTop: '3px',
    display: 'block',
    lineHeight: 1.3,
  };

  const sectionTitleStyle: React.CSSProperties = {
    fontSize: '11px',
    fontWeight: 800,
    textTransform: 'uppercase',
    letterSpacing: '0.07em',
    color: '#0D52D6',
    margin: '0 0 8px 0',
    paddingBottom: '4px',
    borderBottom: '1px solid #E2E8F0',
  };

  // ─────────────────────────────────────────────────────────────────────────────
  // RESUME / ALREADY COMPLETED / SELECT ASSESSMENT SUB-VIEWS
  // ─────────────────────────────────────────────────────────────────────────────
  if (step === 'resume_attempt' && resumableAttempt) {
    return (
      <div
        style={{
          minHeight: '100vh',
          width: '100%',
          background: 'linear-gradient(135deg, #09255A 0%, #0D52D6 55%, #EFF6FF 100%)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          padding: isTabletOrLarger ? '32px 24px' : '16px 12px',
          boxSizing: 'border-box',
          fontFamily: "'Manrope', 'Plus Jakarta Sans', system-ui, sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: '540px',
            width: '100%',
            backgroundColor: '#FFFFFF',
            borderRadius: '20px',
            boxShadow: '0 25px 60px -15px rgba(11, 46, 111, 0.3)',
            padding: isTabletOrLarger ? '36px' : '24px 18px',
            boxSizing: 'border-box',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '20px' }}>
            <img src={cslTypographyLogo} alt="CSL Creator Space Lab" style={{ height: '32px', width: 'auto' }} />
          </div>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              backgroundColor: '#ECFDF5',
              border: '1px solid #A7F3D0',
              color: '#065F46',
              padding: '4px 12px',
              borderRadius: '12px',
              fontSize: '11.5px',
              fontWeight: 800,
              textTransform: 'uppercase',
              marginBottom: '12px',
            }}
          >
            Active Session Verified
          </span>
          <h2 style={{ fontSize: '22px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 8px 0' }}>
            Resume Assessment
          </h2>
          <p style={{ fontSize: '13.5px', color: '#475569', lineHeight: 1.5, margin: '0 0 18px 0' }}>
            Your active session is verified with saved answers and server timer intact.
          </p>
          <div style={{ backgroundColor: '#F8FAFC', borderRadius: '12px', border: '1px solid #E2E8F0', padding: '14px 16px', marginBottom: '18px', fontSize: '13px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
              <span style={{ color: '#64748B', fontWeight: 600 }}>Candidate:</span>
              <strong style={{ color: '#0F172A' }}>{resumableAttempt.full_name || formData.full_name}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
              <span style={{ color: '#64748B', fontWeight: 600 }}>Register No:</span>
              <strong style={{ color: '#0F172A' }}>{formData.register_number}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748B', fontWeight: 600 }}>Assessment:</span>
              <strong style={{ color: '#0D52D6' }}>{resumableAttempt.assessment_title || 'CSL Assessment Track'}</strong>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (resumableAttempt.attempt_id) {
                navigate(`/assessment/exam/${resumableAttempt.attempt_id}`);
              }
            }}
            style={{
              width: '100%',
              height: '46px',
              background: 'linear-gradient(135deg, #0B2E6F 0%, #1455B8 100%)',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '10px',
              fontSize: '14.5px',
              fontWeight: 700,
              cursor: 'pointer',
              marginBottom: '10px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }}
          >
            <span>Resume Assessment</span>
            <ArrowRightIcon size={16} />
          </button>
          <button
            type="button"
            onClick={() => setStep('register')}
            style={{
              width: '100%',
              height: '40px',
              backgroundColor: 'transparent',
              border: '1px solid #CBD5E1',
              borderRadius: '10px',
              fontSize: '13px',
              fontWeight: 600,
              color: '#64748B',
              cursor: 'pointer',
            }}
          >
            Back to Registration
          </button>
        </div>
      </div>
    );
  }

  if (step === 'already_completed' && resumableAttempt) {
    return (
      <div
        style={{
          minHeight: '100vh',
          width: '100%',
          background: 'linear-gradient(135deg, #09255A 0%, #0D52D6 55%, #EFF6FF 100%)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          padding: isTabletOrLarger ? '32px 24px' : '16px 12px',
          boxSizing: 'border-box',
          fontFamily: "'Manrope', 'Plus Jakarta Sans', system-ui, sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: '520px',
            width: '100%',
            backgroundColor: '#FFFFFF',
            borderRadius: '20px',
            boxShadow: '0 25px 60px -15px rgba(11, 46, 111, 0.3)',
            padding: isTabletOrLarger ? '36px' : '24px 18px',
            boxSizing: 'border-box',
            textAlign: 'center',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '18px' }}>
            <img src={cslTypographyLogo} alt="CSL Creator Space Lab" style={{ height: '32px', width: 'auto' }} />
          </div>
          <h2 style={{ fontSize: '22px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 8px 0' }}>
            Assessment Already Completed
          </h2>
          <p style={{ fontSize: '13.5px', color: '#475569', lineHeight: 1.5, margin: '0 0 22px 0' }}>
            Our records indicate you have already submitted your attempt for this assessment.
          </p>
          <button
            type="button"
            onClick={() => {
              if (resumableAttempt.attempt_id) {
                navigate(`/assessment/results/${resumableAttempt.attempt_id}`);
              }
            }}
            style={{
              width: '100%',
              height: '46px',
              background: 'linear-gradient(135deg, #0B2E6F 0%, #1455B8 100%)',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '10px',
              fontSize: '14px',
              fontWeight: 700,
              cursor: 'pointer',
              marginBottom: '10px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }}
          >
            <span>View Submission Confirmation</span>
            <ArrowRightIcon size={16} />
          </button>
          <button
            type="button"
            onClick={() => setStep('register')}
            style={{
              width: '100%',
              height: '40px',
              backgroundColor: 'transparent',
              border: '1px solid #CBD5E1',
              borderRadius: '10px',
              fontSize: '13px',
              fontWeight: 600,
              color: '#64748B',
              cursor: 'pointer',
            }}
          >
            Back to Registration
          </button>
        </div>
      </div>
    );
  }

  if (step === 'select_assessment') {
    return (
      <div
        style={{
          minHeight: '100vh',
          backgroundColor: '#F8FAFC',
          padding: isTabletOrLarger ? '36px 20px' : '16px 12px',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'flex-start',
          boxSizing: 'border-box',
          fontFamily: "'Manrope', 'Plus Jakarta Sans', system-ui, sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: '840px',
            width: '100%',
            backgroundColor: '#FFFFFF',
            borderRadius: '16px',
            boxShadow: '0 10px 30px -5px rgba(11, 46, 111, 0.08)',
            padding: isTabletOrLarger ? '32px' : '20px 16px',
            border: '1px solid #E2E8F0',
            boxSizing: 'border-box',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '12px',
              borderBottom: '1px solid #E2E8F0',
              paddingBottom: '16px',
              marginBottom: '20px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <img src={cslTypographyLogo} alt="CSL Logo" style={{ height: '30px', width: 'auto' }} />
              <div>
                <h1 style={{ fontSize: '20px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                  Assigned Assessments
                </h1>
                <p style={{ fontSize: '13px', color: '#64748B', margin: '2px 0 0 0' }}>
                  Select an assessment assigned to your institution to proceed.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setStep('register');
                navigate('/assessment/register');
              }}
              style={{
                fontSize: '12.5px',
                color: '#475569',
                background: '#F8FAFC',
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
                padding: '7px 14px',
                cursor: 'pointer',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <ArrowLeftIcon size={14} />
              <span>Back to Portal</span>
            </button>
          </div>

          {candidateInfo && (
            <div
              style={{
                backgroundColor: '#EFF6FF',
                borderRadius: '12px',
                padding: '14px 18px',
                marginBottom: '20px',
                border: '1px solid #BFDBFE',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
              }}
            >
              <div>
                <div style={{ fontSize: '14.5px', fontWeight: 700, color: '#0B2E6F' }}>
                  {candidateInfo.full_name}{' '}
                  <span style={{ fontSize: '12px', color: '#475569', fontWeight: 600 }}>
                    ({candidateInfo.register_number})
                  </span>
                </div>
                <div style={{ fontSize: '12.5px', color: '#334155', marginTop: '2px' }}>
                  {candidateInfo.college || formData.college} · {candidateInfo.department || formData.department}
                  {candidateInfo.section ? ` (Section ${candidateInfo.section})` : ''} · {candidateInfo.year_of_study || formData.year_of_study}
                </div>
              </div>
              <span
                style={{
                  backgroundColor: '#DCFCE7',
                  color: '#15803D',
                  padding: '4px 10px',
                  borderRadius: '9999px',
                  fontSize: '11px',
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                <CheckIcon size={12} color="#15803D" />
                <span>Verified Candidate</span>
              </span>
            </div>
          )}

          {loadingAssessments ? (
            <div style={{ textAlign: 'center', padding: '40px', color: '#64748B' }}>
              Loading assigned assessments...
            </div>
          ) : candidateAssessments.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '40px 20px', backgroundColor: '#F8FAFC', borderRadius: '12px', border: '1px dashed #CBD5E1' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#0B2E6F', margin: '0 0 6px 0' }}>
                No Eligible Assessments Available
              </h3>
              <p style={{ fontSize: '13px', color: '#64748B', maxWidth: '420px', margin: '0 auto 16px' }}>
                No eligible assessment is currently assigned or available for <strong>{candidateInfo?.college || formData.college}</strong>.
              </p>
              <button
                type="button"
                onClick={() => {
                  setStep('register');
                  navigate('/assessment/register');
                }}
                style={{ padding: '9px 18px', backgroundColor: '#0B2E6F', color: '#FFFFFF', borderRadius: '8px', border: 'none', fontWeight: 600, fontSize: '13px', cursor: 'pointer' }}
              >
                Return to Registration
              </button>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '14px' }}>
              {candidateAssessments.every((a) => !a.user_can_attempt) && (
                <div
                  role="status"
                  style={{
                    backgroundColor: '#FFFBEB',
                    border: '1px solid #FDE68A',
                    color: '#92400E',
                    padding: '10px 14px',
                    borderRadius: '8px',
                    fontSize: '13px',
                  }}
                >
                  No eligible assessment is currently assigned or available.
                </div>
              )}
              {candidateAssessments.map((assessment) => {
                const canTake = assessment.user_can_attempt;
                const hasCompleted =
                  assessment.latest_attempt_id &&
                  ['SUBMITTED', 'TIMED_OUT', 'FLAGGED_FOR_REVIEW', 'COMPLETED_PENDING_MANUAL_EVALUATION', 'AUTO_SUBMITTED'].includes(assessment.latest_attempt_state || '');
                return (
                  <div
                    key={assessment.id}
                    style={{
                      border: canTake ? '1.5px solid #0D52D6' : '1px solid #E2E8F0',
                      borderRadius: '12px',
                      padding: '18px 20px',
                      backgroundColor: '#FFFFFF',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'monospace', fontSize: '12px', fontWeight: 700, color: '#0B2E6F', backgroundColor: '#EFF6FF', padding: '3px 8px', borderRadius: '6px' }}>
                          {assessment.code}
                        </span>
                        <h3 style={{ fontSize: '16px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>{assessment.title}</h3>
                      </div>
                      <span style={{ fontSize: '12px', fontWeight: 700, padding: '4px 10px', borderRadius: '9999px', backgroundColor: canTake ? '#DCFCE7' : '#F1F5F9', color: canTake ? '#15803D' : '#475569' }}>
                        {assessment.status}
                      </span>
                    </div>
                    {assessment.description && (
                      <p style={{ fontSize: '13px', color: '#475569', margin: 0 }}>{assessment.description}</p>
                    )}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', fontSize: '12.5px', color: '#64748B' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                        <ClockIcon size={14} color="#0D52D6" />
                        {assessment.duration_minutes} mins
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                        <TargetIcon size={14} color="#0D52D6" />
                        {assessment.total_marks} marks
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                        <RepeatIcon size={14} color="#0D52D6" />
                        Attempts: {assessment.attempts_count}/{assessment.max_attempts}
                      </span>
                    </div>
                    <div style={{ marginTop: '4px' }}>
                      {canTake ? (
                        <button
                          type="button"
                          onClick={() => handleSelectAssessment(assessment)}
                          style={{
                            padding: '10px 18px',
                            background: 'linear-gradient(135deg, #0B2E6F 0%, #1455B8 100%)',
                            color: '#FFFFFF',
                            border: 'none',
                            borderRadius: '8px',
                            fontSize: '13.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '8px',
                          }}
                        >
                          <span>Select &amp; Proceed to Instructions</span>
                          <ArrowRightIcon size={15} />
                        </button>
                      ) : hasCompleted && assessment.latest_attempt_id ? (
                        <button
                          type="button"
                          onClick={() => navigate(`/assessment/results/${assessment.latest_attempt_id}`)}
                          style={{
                            padding: '10px 18px',
                            backgroundColor: '#FFFFFF',
                            color: '#0B2E6F',
                            border: '1px solid #0B2E6F',
                            borderRadius: '8px',
                            fontSize: '13px',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '8px',
                          }}
                        >
                          <span>View Scorecard</span>
                          <ArrowRightIcon size={15} />
                        </button>
                      ) : (
                        <span style={{ fontSize: '12.5px', color: '#94A3B8', fontWeight: 600 }}>Assessment Unavailable</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // MAIN PORTAL SHELL (INTEGRATED TWO-COLUMN FULL-PAGE LAYOUT — NO FLOATING CARD)
  // ─────────────────────────────────────────────────────────────────────────────
  const activeAuthTab: 'register' | 'login' | 'recover' =
    step === 'login' ? 'login' : step === 'recover' ? 'recover' : 'register';

  const switchAuthTab = (target: 'register' | 'login' | 'recover') => {
    setError('');
    setLoginError('');
    setRecoveryError('');
    setStep(target);
  };

  const featureHighlights = [
    {
      Icon: IntegrityIcon,
      title: 'CSL Sentinel Protection',
      desc: 'Live fullscreen monitoring, tab-switch auditing, and tamper-resistant exam sessions.',
    },
    {
      Icon: Code2Icon,
      title: 'MCQ & Coding Assessments',
      desc: 'Timed aptitude and multi-language in-browser Python 3 & Java 17 coding sandboxes.',
    },
    {
      Icon: PerformanceChartIcon,
      title: 'Track Your Performance',
      desc: 'Instant submission confirmation with transparent section-level diagnostic breakdowns.',
    },
  ];

  const selectedCollegeName =
    formData.college || colleges.find((c) => c.id === formData.college_id)?.name || '';

  const deptLabelFor =
    formData.college_id && !departmentsLoading && departments.length === 0
      ? 'department'
      : 'department_id';

  const renderIconPrefixBox = (
    hasError: boolean,
    iconNode: React.ReactNode,
    inputNode: React.ReactNode,
    focused?: boolean
  ) => (
    <div
      style={{
        height: '40px',
        display: 'flex',
        alignItems: 'center',
        border: hasError
          ? '1.5px solid #DC2626'
          : focused
            ? '1.5px solid #0D52D6'
            : '1px solid #CBD5E1',
        borderRadius: '8px',
        backgroundColor: '#FFFFFF',
        padding: '0 10px',
        boxSizing: 'border-box',
        gap: '8px',
      }}
    >
      <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
        {iconNode}
      </span>
      {inputNode}
    </div>
  );

  return (
    <div
      data-testid="registration-portal-shell"
      style={{
        minHeight: '100dvh',
        width: '100%',
        overflowX: 'hidden',
        backgroundColor: '#FFFFFF',
        display: 'grid',
        gridTemplateColumns: isDesktop ? 'minmax(350px, 39%) minmax(0, 1fr)' : '1fr',
        gridTemplateRows: isDesktop ? 'minmax(100dvh, auto)' : 'auto 1fr',
        fontFamily: "'Manrope', 'Plus Jakarta Sans', system-ui, sans-serif",
      }}
    >
      {/* LEFT SIDE — INTEGRATED BRANDING */}
      <aside
        data-testid="registration-left-panel"
        style={{
          position: 'relative',
          overflow: 'hidden',
          background: 'linear-gradient(165deg, #08204E 0%, #0D47A1 62%, #1565C0 100%)',
          color: '#FFFFFF',
          padding: isDesktop
            ? isCompactDesktop
              ? '26px 30px'
              : '44px 42px'
            : isTabletOrLarger
              ? '22px 26px'
              : '18px 16px',
          borderRight: isDesktop ? '1px solid #0B357A' : 'none',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: isDesktop ? 'space-between' : 'flex-start',
          gap: isDesktop ? (isCompactDesktop ? '18px' : '28px') : '14px',
          boxSizing: 'border-box',
        }}
      >
        {/* Subtle Integrated Background Geometry (Blue & Yellow Brand Palette) */}
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: '-100px',
            right: '-100px',
            width: '260px',
            height: '260px',
            borderRadius: '50%',
            background: 'radial-gradient(circle, rgba(245, 184, 61, 0.22) 0%, rgba(245, 184, 61, 0) 70%)',
            pointerEvents: 'none',
          }}
        />
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            bottom: '-120px',
            left: '-90px',
            width: '300px',
            height: '300px',
            borderRadius: '50%',
            border: '28px solid rgba(255, 255, 255, 0.05)',
            pointerEvents: 'none',
          }}
        />

        <div style={{ position: 'relative', zIndex: 1 }}>
          {/* Brand Header */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
              marginBottom: isDesktop ? (isCompactDesktop ? '16px' : '24px') : '12px',
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                backgroundColor: '#FFFFFF',
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid rgba(255, 255, 255, 0.25)',
              }}
            >
              <img
                src={cslTypographyLogo}
                alt="Creator Space Lab"
                style={{ height: isCompactDesktop ? '24px' : '28px', width: 'auto', display: 'block', objectFit: 'contain' }}
              />
            </div>

            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '4px 10px',
                borderRadius: '9999px',
                backgroundColor: 'rgba(245, 184, 61, 0.18)',
                border: '1px solid rgba(245, 184, 61, 0.45)',
                color: '#FDE68A',
                fontSize: '10.5px',
                fontWeight: 800,
                letterSpacing: '0.07em',
                textTransform: 'uppercase',
              }}
            >
              Creator Space Lab
            </span>
          </div>

          <h1
            style={{
              fontSize: isCompactDesktop ? '25px' : isDesktop ? '31px' : '22px',
              fontWeight: 800,
              margin: '0 0 8px 0',
              lineHeight: 1.18,
              letterSpacing: '-0.02em',
              color: '#FFFFFF',
            }}
          >
            CSL Assessment Portal
          </h1>
          <p
            style={{
              fontSize: isCompactDesktop ? '13px' : '14px',
              color: '#DBEAFE',
              lineHeight: 1.5,
              margin: 0,
              maxWidth: '460px',
            }}
          >
            Register, authenticate, or recover your examination session with verified institutional credentials.
          </p>
        </div>

        {/* Three Feature Highlights */}
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            display: 'grid',
            gridTemplateColumns: isDesktop ? '1fr' : isTabletOrLarger ? 'repeat(3, minmax(0, 1fr))' : '1fr',
            gap: isCompactDesktop ? '10px' : '12px',
          }}
        >
          {featureHighlights.map(({ Icon, title, desc }) => (
            <div
              key={title}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '11px',
                padding: isCompactDesktop ? '10px 12px' : '12px 14px',
                borderRadius: '10px',
                backgroundColor: 'rgba(255, 255, 255, 0.08)',
                border: '1px solid rgba(255, 255, 255, 0.15)',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '8px',
                  backgroundColor: '#F5B83D',
                  color: '#0B2E6F',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Icon size={18} color="#0B2E6F" />
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: '13px', fontWeight: 700, color: '#FFFFFF', marginBottom: '2px' }}>
                  {title}
                </div>
                <div style={{ fontSize: '11.5px', color: '#DBEAFE', lineHeight: 1.38 }}>{desc}</div>
              </div>
            </div>
          ))}
        </div>

        <div
          style={{
            position: 'relative',
            zIndex: 1,
            fontSize: '11.5px',
            color: isDesktop ? '#BFDBFE' : '#FEF3C7',
            borderTop: '1px solid rgba(255, 255, 255, 0.14)',
            paddingTop: isCompactDesktop ? '10px' : '12px',
            lineHeight: 1.4,
          }}
        >
          {isDesktop
            ? 'Institutional Campus Assessment Platform · Secured Browser Delivery'
            : 'Note: Live assessments require a laptop or desktop browser (min 1024px wide). Registration works cleanly on all devices.'}
        </div>
      </aside>

      {/* RIGHT SIDE — INTEGRATED AUTHENTICATION & REGISTRATION WORKSPACE */}
      <section
        data-testid="registration-right-panel"
        style={{
          backgroundColor: '#FFFFFF',
          padding: isDesktop
            ? isCompactDesktop
              ? '14px 32px'
              : '32px 48px'
            : isTabletOrLarger
              ? '24px 28px'
              : '18px 16px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: isDesktop ? 'center' : 'flex-start',
          alignItems: 'center',
          boxSizing: 'border-box',
          minWidth: 0,
        }}
      >
        <div style={{ width: '100%', maxWidth: '660px', boxSizing: 'border-box' }}>
          {/* Unified 3-Tab Navigation Header */}
          <div
            role="tablist"
            aria-label="Portal Navigation Tabs"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              backgroundColor: '#F1F5F9',
              padding: '3px',
              borderRadius: '10px',
              gap: '4px',
              marginBottom: isCompactDesktop ? '12px' : '18px',
            }}
          >
            {(
              [
                { key: 'register', label: 'Registration', Icon: UserPlusIcon },
                { key: 'login', label: 'Sign In', Icon: LogInIcon },
                { key: 'recover', label: 'Recover Session', Icon: RotateCcwIcon },
              ] as const
            ).map(({ key, label, Icon }) => {
              const isActive = activeAuthTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => switchAuthTab(key)}
                  style={{
                    height: isCompactDesktop ? '36px' : '38px',
                    padding: isTabletOrLarger ? '0 10px' : '0 4px',
                    borderRadius: '8px',
                    border: 'none',
                    fontSize: isTabletOrLarger ? '13px' : '11.5px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    backgroundColor: isActive ? '#0D52D6' : 'transparent',
                    color: isActive ? '#FFFFFF' : '#475569',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: isTabletOrLarger ? '6px' : '4px',
                    whiteSpace: 'nowrap',
                    transition: 'background-color 0.15s ease, color 0.15s ease',
                  }}
                >
                  <Icon size={isTabletOrLarger ? 15 : 13} color={isActive ? '#FFFFFF' : '#0D52D6'} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* ─── TAB 1: REGISTRATION FORM ─────────────────────────────────── */}
          {activeAuthTab === 'register' && (
            <>
              <div style={{ marginBottom: isCompactDesktop ? '10px' : '14px' }}>
                <h2
                  style={{
                    fontSize: isCompactDesktop ? '19px' : '21px',
                    fontWeight: 800,
                    color: '#0B2E6F',
                    margin: '0 0 2px 0',
                    lineHeight: 1.25,
                  }}
                >
                  Student Registration
                </h2>
                <p style={{ fontSize: '12.5px', color: '#64748B', margin: 0 }}>
                  Complete your academic profile to access your eligible assessment round.
                </p>
              </div>

              {resolvedInfo && (
                <div
                  style={{
                    padding: '8px 12px',
                    backgroundColor: '#EFF6FF',
                    border: '1px solid #BFDBFE',
                    borderRadius: '8px',
                    marginBottom: '10px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '10px', fontWeight: 800, color: '#1E40AF', textTransform: 'uppercase' }}>
                      {resolvedInfo.type === 'DRIVE' || resolvedInfo.type === 'DRIVE_INVITATION'
                        ? 'Recruitment Drive Attached'
                        : 'Special Access Invite'}
                    </div>
                    <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0F172A' }}>
                      {resolvedInfo.name} ({resolvedInfo.code})
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: '12px',
                      color: '#16A34A',
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                    }}
                  >
                    <CheckIcon size={14} color="#16A34A" />
                    <span>Active</span>
                  </span>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  style={{
                    backgroundColor: '#FEF2F2',
                    border: '1px solid #FECACA',
                    color: '#991B1B',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    fontSize: '12.5px',
                    lineHeight: 1.4,
                    marginBottom: '10px',
                  }}
                >
                  <strong>Registration Notice:</strong> {error}
                </div>
              )}

              <form
                onSubmit={handleSubmit}
                noValidate
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: isCompactDesktop ? '10px' : '14px',
                }}
              >
                {/* Personal Details Section */}
                <div>
                  <h3 style={sectionTitleStyle}>Personal Details</h3>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: isTabletOrLarger ? 'repeat(2, minmax(0, 1fr))' : '1fr',
                      gap: isCompactDesktop ? '8px 12px' : '10px 14px',
                    }}
                  >
                    {/* Full Name */}
                    <div>
                      <label htmlFor="full_name" style={labelStyle}>
                        <span>Full Name *</span>
                        <span style={{ fontSize: '11px', color: '#94A3B8', fontWeight: 500 }}>
                          {formData.full_name.length}/50
                        </span>
                      </label>
                      <input
                        id="full_name"
                        name="full_name"
                        type="text"
                        required
                        maxLength={50}
                        value={formData.full_name}
                        onChange={handleChange}
                        onBlur={() => handleBlur('full_name')}
                        placeholder="e.g. Aditi Sharma"
                        aria-invalid={Boolean(fieldErrors.full_name)}
                        style={getInputStyle(Boolean(fieldErrors.full_name))}
                      />
                      {fieldErrors.full_name && (
                        <span id="full_name-error" role="alert" style={fieldErrStyle}>
                          {fieldErrors.full_name}
                        </span>
                      )}
                    </div>

                    {/* Register / Roll Number */}
                    <div>
                      <label htmlFor="register_number" style={labelStyle}>
                        <span>Register / Roll Number *</span>
                        <span style={{ fontSize: '11px', color: '#94A3B8', fontWeight: 500 }}>
                          {formData.register_number.length}/25
                        </span>
                      </label>
                      <input
                        id="register_number"
                        name="register_number"
                        type="text"
                        required
                        maxLength={25}
                        value={formData.register_number}
                        onChange={handleChange}
                        onBlur={() => handleBlur('register_number')}
                        placeholder="e.g. 721721U101"
                        aria-invalid={Boolean(fieldErrors.register_number)}
                        style={getInputStyle(Boolean(fieldErrors.register_number))}
                      />
                      {fieldErrors.register_number && (
                        <span id="register_number-error" role="alert" style={fieldErrStyle}>
                          {fieldErrors.register_number}
                        </span>
                      )}
                    </div>

                    {/* College / Institution Dropdown */}
                    <div style={{ position: 'relative' }}>
                      <label htmlFor="college_search_input" style={labelStyle}>
                        <span>College / Institution *</span>
                        <button
                          type="button"
                          onClick={() => {
                            setShowRequestCollegeModal(true);
                            setCollegeRequestSuccess('');
                            setCollegeRequestError('');
                          }}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            fontSize: '11px',
                            fontWeight: 600,
                            color: '#0D52D6',
                            cursor: 'pointer',
                            textDecoration: 'underline',
                          }}
                        >
                          Institution not listed?
                        </button>
                      </label>

                      {selectedCollegeName ? (
                        <div
                          style={{
                            height: '40px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '0 10px',
                            borderRadius: '8px',
                            border: '1.5px solid #0D52D6',
                            backgroundColor: '#EFF6FF',
                            fontSize: '13.5px',
                            color: '#0B2E6F',
                            fontWeight: 600,
                            boxSizing: 'border-box',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                            <CollegesIcon size={15} color="#0D52D6" style={{ flexShrink: 0 }} />
                            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {selectedCollegeName}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={handleClearCollege}
                            title="Change College"
                            aria-label="Clear selected college"
                            style={{
                              background: 'none',
                              border: 'none',
                              color: '#475569',
                              cursor: 'pointer',
                              padding: '2px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              flexShrink: 0,
                            }}
                          >
                            <CloseIcon size={14} />
                          </button>
                        </div>
                      ) : (
                        <div>
                          <div
                            style={{
                              height: '40px',
                              display: 'flex',
                              alignItems: 'center',
                              border:
                                fieldErrors.college_id || fieldErrors.college
                                  ? '1.5px solid #DC2626'
                                  : isCollegeDropdownOpen
                                    ? '1.5px solid #0D52D6'
                                    : '1px solid #CBD5E1',
                              borderRadius: '8px',
                              backgroundColor: collegesLoading ? '#F8FAFC' : '#FFFFFF',
                              padding: '0 10px',
                              boxSizing: 'border-box',
                              gap: '8px',
                            }}
                          >
                            <SearchIcon size={15} color="#0D52D6" style={{ flexShrink: 0 }} />
                            <input
                              id="college_search_input"
                              type="text"
                              placeholder={collegesLoading ? 'Loading institutions...' : 'Search and select college...'}
                              value={collegeSearch}
                              disabled={collegesLoading}
                              onFocus={() => setIsCollegeDropdownOpen(true)}
                              onChange={(e) => {
                                setCollegeSearch(e.target.value);
                                setIsCollegeDropdownOpen(true);
                              }}
                              style={{
                                width: '100%',
                                height: '100%',
                                border: 'none',
                                outline: 'none',
                                fontSize: '13.5px',
                                color: '#0F172A',
                                backgroundColor: 'transparent',
                              }}
                            />
                            <button
                              type="button"
                              aria-label="Toggle college dropdown"
                              onClick={() => setIsCollegeDropdownOpen(!isCollegeDropdownOpen)}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#64748B',
                                cursor: 'pointer',
                                padding: '2px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                flexShrink: 0,
                              }}
                            >
                              <ChevronDownIcon
                                size={15}
                                style={{
                                  transform: isCollegeDropdownOpen ? 'rotate(180deg)' : 'none',
                                  transition: 'transform 150ms ease',
                                }}
                              />
                            </button>
                          </div>

                          {isCollegeDropdownOpen && (
                            <div
                              style={{
                                position: 'absolute',
                                top: '62px',
                                left: 0,
                                right: 0,
                                zIndex: 100,
                                maxHeight: '210px',
                                overflowY: 'auto',
                                backgroundColor: '#FFFFFF',
                                border: '1px solid #CBD5E1',
                                borderRadius: '8px',
                                boxShadow: '0 10px 20px -4px rgba(15, 23, 42, 0.14)',
                              }}
                            >
                              {collegesLoading ? (
                                <div style={{ padding: '12px', textAlign: 'center', color: '#64748B', fontSize: '12.5px' }}>
                                  Loading institutions...
                                </div>
                              ) : (
                                (() => {
                                  const filtered = colleges.filter((c) => {
                                    if (!collegeSearch.trim()) return true;
                                    const term = collegeSearch.toLowerCase();
                                    return (
                                      (c.name || '').toLowerCase().includes(term) ||
                                      (c.code || '').toLowerCase().includes(term) ||
                                      (c.location && c.location.toLowerCase().includes(term))
                                    );
                                  });
                                  if (filtered.length === 0) {
                                    return (
                                      <div style={{ padding: '12px', textAlign: 'center', color: '#64748B', fontSize: '12.5px' }}>
                                        No institution matching "{collegeSearch}"
                                      </div>
                                    );
                                  }
                                  return filtered.map((col) => (
                                    <div
                                      key={col.id}
                                      onClick={() => handleSelectCollege(col)}
                                      style={{
                                        padding: '9px 12px',
                                        borderBottom: '1px solid #F1F5F9',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                      }}
                                    >
                                      <div>
                                        <div style={{ fontWeight: 600, fontSize: '13px', color: '#0F172A' }}>{col.name}</div>
                                        <div style={{ fontSize: '11px', color: '#64748B' }}>
                                          Code: <strong>{col.code}</strong>
                                          {col.location ? ` · ${col.location}` : ''}
                                        </div>
                                      </div>
                                      <span style={{ fontSize: '11px', fontWeight: 700, color: '#0D52D6' }}>Select</span>
                                    </div>
                                  ));
                                })()
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {(fieldErrors.college_id || fieldErrors.college) && (
                        <span id="college_id-error" role="alert" style={fieldErrStyle}>
                          {fieldErrors.college_id || fieldErrors.college}
                        </span>
                      )}
                    </div>

                    {/* Year of Study */}
                    <div>
                      <label htmlFor="year_of_study" style={labelStyle}>
                        <span>Year of Study *</span>
                      </label>
                      <select
                        id="year_of_study"
                        name="year_of_study"
                        value={formData.year_of_study}
                        onChange={handleChange}
                        onBlur={() => handleBlur('year_of_study')}
                        aria-invalid={Boolean(fieldErrors.year_of_study)}
                        style={getInputStyle(Boolean(fieldErrors.year_of_study))}
                      >
                        <option value="">Select Year of Study...</option>
                        <option value="1st Year">1st Year</option>
                        <option value="2nd Year">2nd Year</option>
                        <option value="3rd Year">3rd Year</option>
                        <option value="Final Year">Final Year</option>
                      </select>
                      {fieldErrors.year_of_study && (
                        <span role="alert" style={fieldErrStyle}>{fieldErrors.year_of_study}</span>
                      )}
                    </div>

                    {/* Dependent Department Dropdown */}
                    <div>
                      <label htmlFor={deptLabelFor} style={labelStyle}>
                        <span>Department / Course *</span>
                      </label>
                      {!formData.college_id ? (
                        <select
                          id="department_id"
                          disabled
                          value=""
                          style={{ ...getInputStyle(false), backgroundColor: '#F8FAFC', color: '#94A3B8' }}
                        >
                          <option value="">Select college first</option>
                        </select>
                      ) : departmentsLoading ? (
                        <select
                          id="department_id"
                          disabled
                          value=""
                          style={{ ...getInputStyle(false), backgroundColor: '#F8FAFC', color: '#64748B' }}
                        >
                          <option value="">Loading departments...</option>
                        </select>
                      ) : departments.length > 0 ? (
                        <select
                          id="department_id"
                          name="department_id"
                          value={formData.department_id ? String(formData.department_id) : ''}
                          onChange={handleChange}
                          onBlur={() => handleBlur('department_id')}
                          aria-invalid={Boolean(fieldErrors.department_id)}
                          style={getInputStyle(Boolean(fieldErrors.department_id))}
                        >
                          <option value="">Select department...</option>
                          {departments.map((d) => (
                            <option key={d.id} value={String(d.id)}>
                              {d.name}
                              {d.code ? ` (${d.code})` : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          id="department"
                          name="department"
                          type="text"
                          required
                          maxLength={100}
                          value={formData.department || ''}
                          onChange={handleChange}
                          onBlur={() => handleBlur('department')}
                          placeholder="e.g. Computer Science & Engineering"
                          aria-invalid={Boolean(fieldErrors.department)}
                          style={getInputStyle(Boolean(fieldErrors.department))}
                        />
                      )}
                      {departmentsError && (
                        <span role="alert" style={fieldErrStyle}>{departmentsError}</span>
                      )}
                      {(fieldErrors.department_id || fieldErrors.department) && (
                        <span role="alert" style={fieldErrStyle}>
                          {fieldErrors.department_id || fieldErrors.department}
                        </span>
                      )}
                    </div>

                    {/* Dependent Section Dropdown */}
                    <div>
                      <label htmlFor="section_id" style={labelStyle}>
                        <span>
                          Section {sections.length > 0 ? '*' : '(Optional)'}
                        </span>
                      </label>
                      {!formData.department_id ? (
                        <select
                          id="section_id"
                          disabled
                          value=""
                          style={{ ...getInputStyle(false), backgroundColor: '#F8FAFC', color: '#94A3B8' }}
                        >
                          <option value="">
                            {departments.length === 0 && formData.college_id
                              ? 'No sections required'
                              : 'Select department first'}
                          </option>
                        </select>
                      ) : sectionsLoading ? (
                        <select
                          id="section_id"
                          disabled
                          value=""
                          style={{ ...getInputStyle(false), backgroundColor: '#F8FAFC', color: '#64748B' }}
                        >
                          <option value="">Loading sections...</option>
                        </select>
                      ) : sections.length > 0 ? (
                        <select
                          id="section_id"
                          name="section_id"
                          value={formData.section_id ? String(formData.section_id) : ''}
                          onChange={handleChange}
                          onBlur={() => handleBlur('section_id')}
                          aria-invalid={Boolean(fieldErrors.section_id)}
                          style={getInputStyle(Boolean(fieldErrors.section_id))}
                        >
                          <option value="">Select section...</option>
                          {sections.map((sec) => (
                            <option key={sec.id} value={String(sec.id)}>
                              {sec.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <select
                          id="section_id"
                          disabled
                          value=""
                          style={{ ...getInputStyle(false), backgroundColor: '#F8FAFC', color: '#64748B' }}
                        >
                          <option value="">No sections configured (Optional)</option>
                        </select>
                      )}
                      {sectionsError && <span role="alert" style={fieldErrStyle}>{sectionsError}</span>}
                      {fieldErrors.section_id && (
                        <span role="alert" style={fieldErrStyle}>{fieldErrors.section_id}</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Contact Information Section */}
                <div>
                  <h3 style={sectionTitleStyle}>Contact Information</h3>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: isTabletOrLarger ? 'repeat(2, minmax(0, 1fr))' : '1fr',
                      gap: isCompactDesktop ? '8px 12px' : '10px 14px',
                    }}
                  >
                    {/* College Email */}
                    <div>
                      <label htmlFor="email" style={labelStyle}>
                        <span>College Email *</span>
                      </label>
                      {renderIconPrefixBox(
                        Boolean(fieldErrors.email),
                        <MailIcon size={15} color="#0D52D6" />,
                        <input
                          id="email"
                          name="email"
                          type="email"
                          required
                          maxLength={254}
                          value={formData.email}
                          onChange={handleChange}
                          onBlur={() => handleBlur('email')}
                          placeholder="name@gmail.com"
                          aria-invalid={Boolean(fieldErrors.email)}
                          style={{
                            width: '100%',
                            height: '100%',
                            border: 'none',
                            outline: 'none',
                            fontSize: '13.5px',
                            color: '#0F172A',
                            backgroundColor: 'transparent',
                          }}
                        />
                      )}
                      {fieldErrors.email && (
                        <span id="email-error" role="alert" style={fieldErrStyle}>
                          {fieldErrors.email}
                        </span>
                      )}
                    </div>

                    {/* Mobile Phone Number (Strict 10-digit mobile - BUG-006) */}
                    <div>
                      <label htmlFor="phone_number" style={labelStyle}>
                        <span>Mobile Phone Number *</span>
                        <span style={{ fontSize: '11px', color: '#94A3B8', fontWeight: 500 }}>
                          {formData.phone_number.length}/10 digits
                        </span>
                      </label>
                      {renderIconPrefixBox(
                        Boolean(fieldErrors.phone_number),
                        <PhoneIcon size={15} color="#0D52D6" />,
                        <input
                          id="phone_number"
                          name="phone_number"
                          type="tel"
                          inputMode="numeric"
                          pattern="[0-9]{10}"
                          required
                          maxLength={10}
                          value={formData.phone_number}
                          onChange={handleChange}
                          onPaste={handlePhonePaste}
                          onBlur={() => handleBlur('phone_number')}
                          placeholder="10-digit Indian mobile (e.g. 9876543210)"
                          aria-invalid={Boolean(fieldErrors.phone_number)}
                          style={{
                            width: '100%',
                            height: '100%',
                            border: 'none',
                            outline: 'none',
                            fontSize: '13.5px',
                            color: '#0F172A',
                            backgroundColor: 'transparent',
                          }}
                        />
                      )}
                      {fieldErrors.phone_number && (
                        <span id="phone_number-error" role="alert" style={fieldErrStyle}>
                          {fieldErrors.phone_number}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Optional Drive / Event Access Code */}
                <div
                  style={{
                    backgroundColor: '#F8FAFC',
                    border: '1px solid #E2E8F0',
                    borderRadius: '8px',
                    padding: isCompactDesktop ? '8px 12px' : '10px 12px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px', gap: '8px' }}>
                    <label
                      htmlFor="drive_code_input"
                      style={{
                        fontSize: '12px',
                        fontWeight: 700,
                        color: '#334155',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      <TicketIcon size={14} color="#0D52D6" />
                      <span>
                        Drive / Event Access Code{' '}
                        <span style={{ fontWeight: 500, color: '#64748B' }}>(Optional)</span>
                      </span>
                    </label>
                    {eightDigitCode && (
                      <button
                        type="button"
                        onClick={() => {
                          setEightDigitCode('');
                          setDriveCode('');
                          setResolvedInfo(null);
                        }}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#DC2626',
                          fontSize: '11px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        Clear Code
                      </button>
                    )}
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: isTabletOrLarger ? 'minmax(180px, 230px) 1fr' : '1fr',
                      alignItems: 'center',
                      gap: '10px',
                    }}
                  >
                    <input
                      id="drive_code_input"
                      type="text"
                      maxLength={24}
                      placeholder="e.g. 84920147 (optional)"
                      value={eightDigitCode}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        setEightDigitCode(val);
                        setDriveCode(val);
                      }}
                      style={{
                        ...getInputStyle(false),
                        height: '36px',
                        lineHeight: '34px',
                        border: eightDigitCode ? '1.5px solid #0D52D6' : '1px solid #CBD5E1',
                        fontWeight: eightDigitCode ? 700 : 400,
                      }}
                    />
                    <span
                      style={{
                        fontSize: '11.5px',
                        color: eightDigitCode ? '#15803D' : '#64748B',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        lineHeight: 1.35,
                      }}
                    >
                      {eightDigitCode ? (
                        <>
                          <CheckIcon size={14} color="#16A34A" style={{ flexShrink: 0 }} />
                          <span>Your registration will be linked to this drive / event.</span>
                        </>
                      ) : (
                        'Leave blank to register directly for assessments assigned to your college.'
                      )}
                    </span>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  style={{
                    width: '100%',
                    height: '42px',
                    background: loading ? '#94A3B8' : 'linear-gradient(135deg, #0B2E6F 0%, #0D52D6 100%)',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '8px',
                    fontSize: '14px',
                    fontWeight: 700,
                    cursor: loading ? 'not-allowed' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                  }}
                >
                  <span>{loading ? 'Validating Registration...' : 'Register & Continue to Assessment'}</span>
                  {!loading && <ArrowRightIcon size={16} color="#FFFFFF" />}
                </button>
              </form>

              {/* Consistent Footer Navigation Links */}
              <div
                style={{
                  marginTop: isCompactDesktop ? '10px' : '14px',
                  paddingTop: isCompactDesktop ? '10px' : '12px',
                  borderTop: '1px solid #E2E8F0',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  gap: '8px',
                  fontSize: '12.5px',
                  color: '#64748B',
                }}
              >
                <span>
                  Already registered?{' '}
                  <button
                    type="button"
                    onClick={() => switchAuthTab('login')}
                    style={{ background: 'none', border: 'none', padding: 0, color: '#0D52D6', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                  >
                    Sign In
                  </button>
                </span>
                <span>
                  Facing an issue?{' '}
                  <button
                    type="button"
                    onClick={() => switchAuthTab('recover')}
                    style={{ background: 'none', border: 'none', padding: 0, color: '#0D52D6', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                  >
                    Recover Session
                  </button>
                </span>
              </div>
            </>
          )}

          {/* ─── TAB 2: SIGN IN ───────────────────────────────────────────── */}
          {activeAuthTab === 'login' && (
            <div data-testid="signin-tab-panel">
              <div style={{ marginBottom: '18px' }}>
                <span
                  style={{
                    display: 'inline-block',
                    padding: '4px 10px',
                    borderRadius: '9999px',
                    backgroundColor: '#EFF6FF',
                    color: '#0D52D6',
                    fontSize: '11px',
                    fontWeight: 800,
                    textTransform: 'uppercase',
                    marginBottom: '8px',
                  }}
                >
                  Returning Candidate
                </span>
                <h2 style={{ fontSize: '21px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 4px 0' }}>
                  Sign In to Your Assessment
                </h2>
                <p style={{ fontSize: '13px', color: '#64748B', margin: 0 }}>
                  Enter your registered credentials to access or continue your eligible assessment round.
                </p>
              </div>

              {loginError && (
                <div
                  role="alert"
                  style={{
                    backgroundColor: '#FEF2F2',
                    border: '1px solid #FECACA',
                    color: '#991B1B',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    lineHeight: 1.45,
                    marginBottom: '14px',
                  }}
                >
                  <strong>Sign-In Notice:</strong> {loginError}
                </div>
              )}

              <form onSubmit={handleLoginSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                  <label htmlFor="login_register_number" style={labelStyle}>
                    <span>Register / Roll Number *</span>
                  </label>
                  <input
                    id="login_register_number"
                    type="text"
                    placeholder="e.g. CB.EN.U4CSE21001"
                    value={loginRegNumber}
                    onChange={(e) => setLoginRegNumber(e.target.value)}
                    style={getInputStyle(false)}
                  />
                </div>

                <div>
                  <label htmlFor="login_email" style={labelStyle}>
                    <span>Registered College Email *</span>
                  </label>
                  {renderIconPrefixBox(
                    false,
                    <MailIcon size={15} color="#0D52D6" />,
                    <input
                      id="login_email"
                      type="email"
                      placeholder="e.g. name@gmail.com"
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      style={{
                        width: '100%',
                        height: '100%',
                        border: 'none',
                        outline: 'none',
                        fontSize: '13.5px',
                        color: '#0F172A',
                        backgroundColor: 'transparent',
                      }}
                    />
                  )}
                </div>

                <button
                  type="submit"
                  disabled={loginLoading}
                  style={{
                    width: '100%',
                    height: '42px',
                    background: loginLoading ? '#94A3B8' : 'linear-gradient(135deg, #0B2E6F 0%, #0D52D6 100%)',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '8px',
                    fontSize: '14px',
                    fontWeight: 700,
                    cursor: loginLoading ? 'not-allowed' : 'pointer',
                    marginTop: '4px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                  }}
                >
                  <span>{loginLoading ? 'Verifying Credentials...' : 'Sign In & Access Assessment'}</span>
                  {!loginLoading && <ArrowRightIcon size={16} color="#FFFFFF" />}
                </button>
              </form>

              <div
                style={{
                  marginTop: '18px',
                  paddingTop: '12px',
                  borderTop: '1px solid #E2E8F0',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  gap: '8px',
                  fontSize: '12.5px',
                  color: '#64748B',
                }}
              >
                <button
                  type="button"
                  onClick={() => switchAuthTab('register')}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    color: '#0D52D6',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                  }}
                >
                  <ArrowLeftIcon size={14} color="#0D52D6" />
                  <span>New Candidate Registration</span>
                </button>
                <button
                  type="button"
                  onClick={() => switchAuthTab('recover')}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    color: '#0D52D6',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                  }}
                >
                  <span>Interrupted exam? Recover Session</span>
                  <ArrowRightIcon size={14} color="#0D52D6" />
                </button>
              </div>
            </div>
          )}

          {/* ─── TAB 3: RECOVER SESSION ───────────────────────────────────── */}
          {activeAuthTab === 'recover' && (
            <div data-testid="recover-tab-panel">
              <div style={{ marginBottom: '18px' }}>
                <span
                  style={{
                    display: 'inline-block',
                    padding: '4px 10px',
                    borderRadius: '9999px',
                    backgroundColor: '#FEF3C7',
                    border: '1px solid #FCD34D',
                    color: '#92400E',
                    fontSize: '11px',
                    fontWeight: 800,
                    textTransform: 'uppercase',
                    marginBottom: '8px',
                  }}
                >
                  Emergency Session Recovery
                </span>
                <h2 style={{ fontSize: '21px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 4px 0' }}>
                  Recover In-Flight Attempt
                </h2>
                <p style={{ fontSize: '13px', color: '#64748B', margin: 0, lineHeight: 1.5 }}>
                  If your test was interrupted by disconnection or accidental closure, verify your details to restore your attempt, saved answers, and remaining server time.
                </p>
              </div>

              {recoveryError && (
                <div
                  role="alert"
                  style={{
                    backgroundColor: '#FEF2F2',
                    border: '1px solid #FECACA',
                    color: '#991B1B',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    lineHeight: 1.45,
                    marginBottom: '14px',
                  }}
                >
                  <strong>Recovery Notice:</strong> {recoveryError}
                </div>
              )}

              <form onSubmit={handleRecoverySubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                  <label htmlFor="recover_register_number" style={labelStyle}>
                    <span>Register / Roll Number *</span>
                  </label>
                  <input
                    id="recover_register_number"
                    type="text"
                    value={recoveryRegNumber}
                    onChange={(e) => setRecoveryRegNumber(e.target.value)}
                    placeholder="e.g. 910021104001"
                    required
                    style={getInputStyle(false)}
                  />
                </div>

                <div>
                  <label htmlFor="recover_verification_factor" style={labelStyle}>
                    <span>Verification Factor (Email or Mobile Phone) *</span>
                  </label>
                  <input
                    id="recover_verification_factor"
                    type="text"
                    value={recoveryVerification}
                    onChange={(e) => setRecoveryVerification(e.target.value)}
                    placeholder="Enter registered email or 10-digit mobile number"
                    required
                    style={getInputStyle(false)}
                  />
                  <span style={{ fontSize: '11.5px', color: '#64748B', marginTop: '4px', display: 'block' }}>
                    Self-service recovery is limited to 1 time per attempt unless extra recovery is granted by an administrator.
                  </span>
                </div>

                <button
                  type="submit"
                  disabled={recoveryLoading}
                  style={{
                    width: '100%',
                    height: '42px',
                    background: recoveryLoading ? '#94A3B8' : 'linear-gradient(135deg, #0B2E6F 0%, #0D52D6 100%)',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '8px',
                    fontSize: '14px',
                    fontWeight: 700,
                    cursor: recoveryLoading ? 'not-allowed' : 'pointer',
                    marginTop: '4px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                  }}
                >
                  <span>{recoveryLoading ? 'Verifying & Restoring Session...' : 'Restore Examination Session'}</span>
                  {!recoveryLoading && <ArrowRightIcon size={16} color="#FFFFFF" />}
                </button>
              </form>

              <div
                style={{
                  marginTop: '18px',
                  paddingTop: '12px',
                  borderTop: '1px solid #E2E8F0',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  gap: '8px',
                  fontSize: '12.5px',
                  color: '#64748B',
                }}
              >
                <button
                  type="button"
                  onClick={() => switchAuthTab('register')}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    color: '#0D52D6',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                  }}
                >
                  <ArrowLeftIcon size={14} color="#0D52D6" />
                  <span>Back to Registration</span>
                </button>
                <button
                  type="button"
                  onClick={() => switchAuthTab('login')}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    color: '#0D52D6',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                  }}
                >
                  <span>Already registered? Sign In</span>
                  <ArrowRightIcon size={14} color="#0D52D6" />
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Institution Addition Request Modal */}
      {showRequestCollegeModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '16px',
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '14px',
              padding: '24px',
              maxWidth: '460px',
              width: '100%',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.2)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                Request Institution Addition
              </h3>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setShowRequestCollegeModal(false)}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: '#64748B',
                  display: 'inline-flex',
                  alignItems: 'center',
                  padding: '4px',
                }}
              >
                <CloseIcon size={18} />
              </button>
            </div>
            <p style={{ fontSize: '12.5px', color: '#64748B', lineHeight: 1.5, margin: '0 0 16px 0' }}>
              If your college is not listed, submit your institution details for verification.
            </p>
            {collegeRequestSuccess ? (
              <div style={{ padding: '12px', backgroundColor: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: '8px', color: '#065F46', fontSize: '13px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <CheckIcon size={15} color="#059669" />
                  <span>{collegeRequestSuccess}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowRequestCollegeModal(false)}
                  style={{ display: 'block', marginTop: '12px', padding: '7px 14px', backgroundColor: '#059669', color: '#FFFFFF', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                >
                  Close
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitCollegeRequest} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {collegeRequestError && (
                  <div style={{ padding: '10px', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: '6px', color: '#DC2626', fontSize: '12px' }}>
                    {collegeRequestError}
                  </div>
                )}
                <div>
                  <label style={labelStyle}>Institution Full Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Government College of Engineering"
                    value={requestCollegeForm.institution_name}
                    onChange={(e) => setRequestCollegeForm({ ...requestCollegeForm, institution_name: e.target.value })}
                    style={getInputStyle(false)}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: isTabletOrLarger ? '1fr 1fr' : '1fr', gap: '10px' }}>
                  <div>
                    <label style={labelStyle}>City / District</label>
                    <input
                      type="text"
                      placeholder="e.g. Chennai"
                      value={requestCollegeForm.city}
                      onChange={(e) => setRequestCollegeForm({ ...requestCollegeForm, city: e.target.value })}
                      style={getInputStyle(false)}
                    />
                  </div>
                  <div>
                    <label style={labelStyle}>State</label>
                    <input
                      type="text"
                      placeholder="e.g. Tamil Nadu"
                      value={requestCollegeForm.state}
                      onChange={(e) => setRequestCollegeForm({ ...requestCollegeForm, state: e.target.value })}
                      style={getInputStyle(false)}
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '6px' }}>
                  <button
                    type="button"
                    onClick={() => setShowRequestCollegeModal(false)}
                    style={{ padding: '8px 14px', backgroundColor: '#F1F5F9', border: '1px solid #CBD5E1', borderRadius: '8px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submittingCollegeRequest}
                    style={{ padding: '8px 18px', backgroundColor: '#0D52D6', color: '#FFFFFF', border: 'none', borderRadius: '8px', fontSize: '13px', fontWeight: 700, cursor: submittingCollegeRequest ? 'not-allowed' : 'pointer' }}
                  >
                    {submittingCollegeRequest ? 'Submitting...' : 'Submit Request'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
