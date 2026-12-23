//! System services used around the web view. Only Windows is packaged; other systems
//! get neutral fallbacks so the crate still builds and tests there.

use std::process::{Child, Command, Stdio};

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0_u8; N];
    getrandom::fill(&mut bytes).expect("the system random generator is unavailable");
    bytes
}

/// Prevents a console window from flashing when a background program starts.
pub fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

pub fn open_in_browser(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    let (program, arguments) = ("rundll32", vec!["url.dll,FileProtocolHandler", url]);
    #[cfg(target_os = "macos")]
    let (program, arguments) = ("open", vec![url]);
    #[cfg(all(unix, not(target_os = "macos")))]
    let (program, arguments) = ("xdg-open", vec![url]);

    Command::new(program)
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("Impossible d'ouvrir le navigateur : {err}"))
}

pub use imp::{claim_single_instance, confirm, ProcessGroup};

#[cfg(windows)]
mod imp {
    use super::Child;
    use std::{io, os::windows::io::AsRawHandle, ptr};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE},
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            Threading::CreateMutexW,
        },
        UI::WindowsAndMessaging::{
            FindWindowW, MessageBoxW, SetForegroundWindow, ShowWindow, IDYES, MB_ICONQUESTION,
            MB_SETFOREGROUND, MB_YESNO, SW_RESTORE,
        },
    };

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain([0]).collect()
    }

    /// A Job Object: Windows kills every process in it when the last handle closes, which
    /// also happens when this application crashes or is killed.
    pub struct ProcessGroup(HANDLE);

    // SAFETY: a job handle is not tied to the thread that created it.
    unsafe impl Send for ProcessGroup {}

    impl ProcessGroup {
        pub fn adopt(child: &Child) -> io::Result<Self> {
            // SAFETY: every pointer refers to a live local value of the size passed along,
            // and the handles are owned by `group` and `child`.
            unsafe {
                let handle = CreateJobObjectW(ptr::null(), ptr::null());
                if handle.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let group = Self(handle);
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let configured = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    ptr::from_ref(&limits).cast(),
                    size_of_val(&limits) as u32,
                );
                if configured == 0 || AssignProcessToJobObject(handle, child.as_raw_handle()) == 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(group)
            }
        }
    }

    impl Drop for ProcessGroup {
        fn drop(&mut self) {
            // SAFETY: the handle is owned and closed only here.
            unsafe { CloseHandle(self.0) };
        }
    }

    /// Returns false, after focusing its window, when the application already runs.
    /// Two copies would each load the models and exhaust the video memory.
    pub fn claim_single_instance(identifier: &str, window_title: &str) -> bool {
        let name = wide(&format!("Local\\{identifier}"));
        let (class, title) = (wide("Tauri Window"), wide(window_title));
        // SAFETY: the strings are NUL-terminated and outlive the calls. The mutex handle is
        // deliberately kept open until the process exits.
        unsafe {
            let mutex = CreateMutexW(ptr::null(), 0, name.as_ptr());
            if mutex.is_null() || GetLastError() != ERROR_ALREADY_EXISTS {
                return true;
            }
            let window = FindWindowW(class.as_ptr(), title.as_ptr());
            if !window.is_null() {
                ShowWindow(window, SW_RESTORE);
                SetForegroundWindow(window);
            }
        }
        false
    }

    /// Native question the web page can neither draw nor answer. Blocks the calling thread.
    pub fn confirm(title: &str, message: &str) -> bool {
        let (title, message) = (wide(title), wide(message));
        // SAFETY: the strings are NUL-terminated and outlive the call; no owner window.
        let answer = unsafe {
            MessageBoxW(
                ptr::null_mut(),
                message.as_ptr(),
                title.as_ptr(),
                MB_YESNO | MB_ICONQUESTION | MB_SETFOREGROUND,
            )
        };
        answer == IDYES
    }
}

#[cfg(not(windows))]
mod imp {
    use super::Child;
    use std::io;

    /// The Python server watches its parent process on these systems.
    pub struct ProcessGroup;

    impl ProcessGroup {
        pub fn adopt(_child: &Child) -> io::Result<Self> {
            Ok(Self)
        }
    }

    pub fn claim_single_instance(_identifier: &str, _window_title: &str) -> bool {
        true
    }

    pub fn confirm(_title: &str, _message: &str) -> bool {
        true
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::ProcessGroup;
    use std::{
        process::{Command, Stdio},
        time::{Duration, Instant},
    };

    #[test]
    fn closing_the_group_kills_the_child() {
        let mut child = Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let group = ProcessGroup::adopt(&child).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        // Same effect as the operating system closing the handles of a crashed application.
        drop(group);
        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "the child survived its group");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
