import React, { useEffect, useMemo, useState } from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { io } from "socket.io-client";
import { Activity, Briefcase, ClipboardList, Pause, Play, RefreshCcw, Server, X, CheckCircle2, Clock, PlayCircle, AlertCircle, CalendarClock, Folder, Key } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip as RechartsTooltip, XAxis, YAxis } from "recharts";
import "./styles.css";

const apiUrl = import.meta.env.VITE_API_URL ?? "http://localhost:4000";
const wsUrl = import.meta.env.VITE_WS_URL ?? apiUrl;

type ApiList<T> = { data: T[]; pagination?: { limit: number; offset: number } };
type Queue = { id: string; name: string; paused: boolean; max_concurrency: number; project_id: string; pending?: number; active?: number; completed?: number; dead_lettered?: number };
type Job = { id: string; name: string; status: string; queue_id: string; attempts: number; max_attempts: number; run_at: string; created_at: string; claimed_at?: string; started_at?: string; completed_at?: string; failed_at?: string; last_error?: string; payload: any };
type Worker = { id: string; status: string; concurrency: number; last_seen_at?: string; in_flight?: number };
type Project = { id: string; name: string; created_at: string; updated_at: string; api_key_hash?: string };

const queryClient = new QueryClient();

function useToken() {
  const [token, setToken] = useState(() => localStorage.getItem("scheduler-token") ?? "");
  const save = (value: string) => {
    localStorage.setItem("scheduler-token", value);
    setToken(value);
  };
  return { token, save };
}

function App() {
  const auth = useToken();
  return (
    <QueryClientProvider client={queryClient}>
      {auth.token ? <Dashboard token={auth.token} /> : <Login onToken={auth.save} />}
    </QueryClientProvider>
  );
}

function Login({ onToken }: { onToken: (token: string) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("admin@example.com");
  const [password, setPassword] = useState("password123");
  const [name, setName] = useState("");

  const login = useMutation({
    mutationFn: async () => {
      const response = await fetch(`${apiUrl}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password })
      });
      if (!response.ok) throw new Error("Invalid email or password");
      return response.json();
    },
    onSuccess: (data) => onToken(data.token)
  });

  const register = useMutation({
    mutationFn: async () => {
      const response = await fetch(`${apiUrl}/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, name })
      });
      if (!response.ok) {
        const body = await response.text();
        throw new Error(response.status === 409 ? "Email already in use" : "Registration failed");
      }
      return response.json();
    },
    onSuccess: (data) => onToken(data.token)
  });

  return (
    <main className="min-h-screen grid place-items-center bg-slate-900 p-6">
      <form className="w-full max-w-sm bg-slate-800 border border-slate-700 rounded-lg p-8 grid gap-6 shadow-2xl" onSubmit={(e) => { 
        e.preventDefault(); 
        if (mode === "login") login.mutate(); 
        else register.mutate(); 
      }}>
        <h1 className="text-xl font-medium text-slate-50 tracking-tight">{mode === "login" ? "Sign in to Scheduler" : "Create an Account"}</h1>
        
        {mode === "register" && (
          <label className="grid gap-2 text-sm text-slate-400">
            Full Name
            <input required minLength={1} className="bg-slate-900 border border-slate-700 rounded-md h-10 px-3 text-slate-50 focus-ring" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label className="grid gap-2 text-sm text-slate-400">
          Email
          <input required type="email" className="bg-slate-900 border border-slate-700 rounded-md h-10 px-3 text-slate-50 focus-ring" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="grid gap-2 text-sm text-slate-400">
          Password
          <input required type="password" minLength={mode === "register" ? 8 : 1} className="bg-slate-900 border border-slate-700 rounded-md h-10 px-3 text-slate-50 focus-ring" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <button type="submit" disabled={login.isPending || register.isPending} className="bg-white text-slate-900 hover:bg-slate-100 font-medium h-10 rounded-md focus-ring transition-colors disabled:opacity-50">
          {mode === "login" ? (login.isPending ? "Signing in..." : "Sign in") : (register.isPending ? "Signing up..." : "Sign up")}
        </button>
        {login.error ? <p className="text-rose-400 text-sm">{login.error.message}</p> : null}
        {register.error ? <p className="text-rose-400 text-sm">{register.error.message}</p> : null}
        
        <div className="text-center text-sm text-slate-400 mt-2">
          {mode === "login" ? (
            <p>Don't have an account? <button type="button" className="text-indigo-400 hover:text-indigo-300 transition-colors" onClick={() => { setMode("register"); setEmail(""); setPassword(""); setName(""); }}>Sign up</button></p>
          ) : (
            <p>Already have an account? <button type="button" className="text-indigo-400 hover:text-indigo-300 transition-colors" onClick={() => { setMode("login"); setEmail("admin@example.com"); setPassword("password123"); }}>Log in</button></p>
          )}
        </div>
      </form>
    </main>
  );
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    queued: "text-slate-400 bg-slate-400/10 border-slate-400/20",
    scheduled: "text-cyan-400 bg-cyan-400/10 border-cyan-400/20",
    claimed: "text-blue-400 bg-blue-400/10 border-blue-400/20",
    running: "text-blue-400 bg-blue-400/10 border-blue-400/20",
    completed: "text-emerald-400 bg-emerald-400/10 border-emerald-400/20",
    failed: "text-rose-400 bg-rose-400/10 border-rose-400/20",
    dead_lettered: "text-amber-400 bg-amber-400/10 border-amber-400/20",
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border capitalize ${colors[status] || colors.queued}`}>
      {status.replace("_", " ")}
    </span>
  );
}

function Dashboard({ token }: { token: string }) {
  const [activeTab, setActiveTab] = useState<"explorer" | "projects" | "queues" | "workers" | "metrics">("explorer");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [showCreateQueue, setShowCreateQueue] = useState(false);
  const [showCreateProject, setShowCreateProject] = useState(false);

  const client = useQueryClient();
  const headers = useMemo(() => ({ authorization: `Bearer ${token}` }), [token]);
  const api = async <T,>(path: string): Promise<T> => {
    const response = await fetch(`${apiUrl}${path}`, { headers });
    if (!response.ok) throw new Error(path);
    return response.json();
  };

  // Keep a ref so the socket event handler can read the latest selectedJobId
  // without being recreated (and causing reconnects) on every selection.
  const selectedJobIdRef = React.useRef(selectedJobId);
  selectedJobIdRef.current = selectedJobId;

  useEffect(() => {
    const socket = io(wsUrl, { transports: ["websocket"] });
    socket.on("scheduler:event", (e) => {
      client.invalidateQueries();
      if (e.jobId && selectedJobIdRef.current === e.jobId) {
        client.invalidateQueries({ queryKey: ["job", e.jobId] });
      }
    });
    return () => { socket.close(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]); // intentionally omits selectedJobId — accessed via ref above

  const queues = useQuery({ queryKey: ["queues"], queryFn: async () => {
    const qs = await api<ApiList<Queue>>("/queues");
    const enriched = await Promise.all(qs.data.map(async (q) => {
      try {
        const stats = await api<{data: any}>(`/queues/${q.id}/stats`);
        return { ...q, ...stats.data };
      } catch (e) { return q; }
    }));
    return { data: enriched };
  }});

  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api<ApiList<Project>>("/projects") });
  const workers = useQuery({ queryKey: ["workers"], queryFn: () => api<ApiList<Worker>>("/workers") });
  const metrics = useQuery({ queryKey: ["metrics"], queryFn: () => api<{ data: any }>("/metrics") });

  const createJob = useMutation({
    mutationFn: async () => {
      const q = queues.data?.data?.[0];
      if (!q) throw new Error("No queue available to create a job in.");
      const res = await fetch(`${apiUrl}/jobs`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          queueId: q.id,
          projectId: (q as any).project_id,
          name: "Test Job " + Math.random().toString(36).slice(2, 6),
          webhookUrl: "http://api:4000/webhook/test",
          payload: { action: "test" }
        })
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`Failed to create job: ${res.status} ${body}`);
      }
    },
    onSuccess: () => client.invalidateQueries(),
    onError: (err) => alert(err.message)
  });

  const workerCount = workers.data?.data.length ?? 0;

  return (
    <div className="flex h-screen overflow-hidden bg-slate-900 text-slate-50 font-sans selection:bg-indigo-500/30">
      <nav className="w-56 bg-slate-900 border-r border-slate-800 flex flex-col pt-4">
        <div className="px-4 mb-6 flex items-center gap-2">
          <Activity className="text-white" size={20} />
          <span className="font-semibold tracking-tight text-white">Scheduler</span>
        </div>
        <div className="flex flex-col gap-1 px-2 flex-1">
          <NavButton icon={<ClipboardList size={16}/>} label="Job Explorer" active={activeTab === "explorer"} onClick={() => setActiveTab("explorer")} />
          <NavButton icon={<Folder size={16}/>} label="Projects" active={activeTab === "projects"} onClick={() => setActiveTab("projects")} />
          <NavButton icon={<Briefcase size={16}/>} label="Queues" active={activeTab === "queues"} onClick={() => setActiveTab("queues")} />
          <NavButton icon={<Server size={16}/>} label="Workers" active={activeTab === "workers"} onClick={() => setActiveTab("workers")} />
          <NavButton icon={<Activity size={16}/>} label="Metrics" active={activeTab === "metrics"} onClick={() => setActiveTab("metrics")} />
        </div>
        <div className="p-4 border-t border-slate-800 text-xs text-slate-400 flex justify-between items-center">
          <span>{workerCount} {workerCount === 1 ? "Worker" : "Workers"} Online</span>
          <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
        </div>
      </nav>

      <main className="flex-1 flex flex-col min-w-0 bg-[#0B1120]">
        <header className="h-14 border-b border-slate-800 flex items-center justify-between px-6 bg-slate-900">
          <div className="flex items-center gap-2 text-sm text-slate-400 capitalize">
            <span className="hover:text-slate-50 transition-colors cursor-pointer" onClick={() => setActiveTab(activeTab)}>
              {activeTab.replace("_", " ")}
            </span>
          </div>
          <div className="flex items-center gap-4">
            {activeTab === "projects" && (
              <button 
                onClick={() => setShowCreateProject(true)}
                className="bg-white text-slate-900 hover:bg-slate-100 font-medium text-sm h-8 px-3 rounded-md focus-ring transition-colors shadow-sm"
              >
                Create Project
              </button>
            )}
            {activeTab === "queues" && (
              <button 
                onClick={() => setShowCreateQueue(true)}
                className="bg-white text-slate-900 hover:bg-slate-100 font-medium text-sm h-8 px-3 rounded-md focus-ring transition-colors shadow-sm"
              >
                Create Queue
              </button>
            )}
            <button 
              onClick={() => createJob.mutate()} 
              disabled={createJob.isPending}
              className="bg-slate-800 text-white hover:bg-slate-700 font-medium text-sm h-8 px-3 rounded-md focus-ring transition-colors border border-slate-700 disabled:opacity-50"
            >
              {createJob.isPending ? "Creating..." : "Create Test Job"}
            </button>
          </div>
        </header>
        
        <div className="flex-1 overflow-auto relative flex flex-col">
          {activeTab === "explorer" && <JobExplorer api={api} headers={headers} onSelectJob={setSelectedJobId} />}
          {activeTab === "projects" && <ProjectList projects={projects.data?.data ?? []} />}
          {activeTab === "queues" && <QueueList queues={queues.data?.data ?? []} api={api} headers={headers} />}
          {activeTab === "workers" && <WorkerStatus workers={workers.data?.data ?? []} />}
          {activeTab === "metrics" && <MetricsDashboard metrics={metrics.data?.data} />}
        </div>
      </main>

      {selectedJobId && (
        <JobDetailPanel 
          jobId={selectedJobId} 
          onClose={() => setSelectedJobId(null)} 
          api={api} 
          headers={headers} 
        />
      )}
      {showCreateQueue && (
        <CreateQueueModal 
          onClose={() => setShowCreateQueue(false)} 
          headers={headers} 
        />
      )}
      {showCreateProject && (
        <CreateProjectModal 
          onClose={() => setShowCreateProject(false)} 
          headers={headers} 
        />
      )}
    </div>
  );
}

function NavButton({ icon, label, active, onClick }: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void }) {
  return (
    <button 
      onClick={onClick}
      className={`flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors focus-ring w-full text-left
        ${active ? "bg-slate-800 text-white font-medium" : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-100"}`}
    >
      {icon} {label}
    </button>
  );
}

function ProjectList({ projects }: { projects: Project[] }) {
  if (projects.length === 0) {
    return (
      <div className="p-8 text-center text-slate-400">
        <Folder size={48} className="mx-auto mb-4 opacity-20" />
        <p className="mb-4">No projects found.</p>
        <p className="text-sm">Create a project to get started.</p>
      </div>
    );
  }
  return (
    <div className="p-6 grid gap-4 grid-cols-1 md:grid-cols-2 xl:grid-cols-3">
      {projects.map(p => (
        <div key={p.id} className="bg-slate-800 border border-slate-700 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-medium text-slate-50 flex items-center gap-2">
              <Folder size={18} className="text-indigo-400" />
              {p.name}
            </h3>
          </div>
          <div className="grid grid-cols-2 gap-4 text-sm text-slate-400">
            <div>
              <div className="text-slate-500 mb-1">Project ID</div>
              <div className="font-mono text-xs">{p.id}</div>
            </div>
            <div>
              <div className="text-slate-500 mb-1">Created At</div>
              <div className="font-mono text-xs">{new Date(p.created_at).toLocaleDateString()}</div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function CreateProjectModal({ onClose, headers }: { onClose: () => void; headers: any }) {
  const [name, setName] = useState("");
  const [createdApiKey, setCreatedApiKey] = useState<string | null>(null);
  const client = useQueryClient();

  const create = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${apiUrl}/projects`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ name })
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`Failed to create project: ${res.status} ${body}`);
      }
      return res.json();
    },
    onSuccess: (data) => {
      client.invalidateQueries({ queryKey: ["projects"] });
      setCreatedApiKey(data.apiKey);
    }
  });

  if (createdApiKey) {
    return (
      <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50 backdrop-blur-sm">
        <div className="bg-slate-800 border border-slate-700 rounded-xl w-full max-w-md overflow-hidden shadow-2xl p-6">
          <div className="flex items-center gap-3 text-emerald-400 mb-4">
            <CheckCircle2 size={24} />
            <h2 className="text-lg font-medium text-white">Project Created!</h2>
          </div>
          <p className="text-sm text-slate-400 mb-6">
            Please copy your API key now. You will not be able to see it again!
          </p>
          <div className="bg-slate-900 border border-slate-700 p-4 rounded-md font-mono text-sm text-slate-300 break-all mb-6">
            {createdApiKey}
          </div>
          <div className="flex justify-end">
            <button onClick={onClose} className="bg-indigo-600 text-white hover:bg-indigo-700 font-medium h-10 px-4 rounded-md focus-ring transition-colors">
              Done
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50 backdrop-blur-sm">
      <form onSubmit={(e) => { e.preventDefault(); create.mutate(); }} className="bg-slate-800 border border-slate-700 rounded-xl w-full max-w-md overflow-hidden shadow-2xl">
        <div className="px-6 py-4 border-b border-slate-700 flex justify-between items-center bg-slate-800/50">
          <h2 className="text-lg font-medium text-slate-50">Create New Project</h2>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-50 transition-colors">
            <X size={20} />
          </button>
        </div>
        <div className="p-6 grid gap-6">
          <label className="grid gap-2 text-sm text-slate-400">
            Project Name
            <input 
              autoFocus
              required 
              value={name} 
              onChange={e => setName(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded-md h-10 px-3 text-slate-50 focus-ring w-full placeholder:text-slate-600" 
              placeholder="e.g. Email Notifications"
            />
          </label>
        </div>
        <div className="px-6 py-4 border-t border-slate-700 bg-slate-800/50 flex justify-end gap-3">
          <button type="button" onClick={onClose} className="text-slate-300 hover:text-white font-medium h-10 px-4 rounded-md focus-ring transition-colors">Cancel</button>
          <button type="submit" disabled={create.isPending} className="bg-white text-slate-900 hover:bg-slate-100 font-medium h-10 px-4 rounded-md focus-ring transition-colors disabled:opacity-50 flex items-center gap-2">
            {create.isPending ? "Creating..." : "Create Project"}
          </button>
        </div>
        {create.error && <div className="p-4 bg-rose-500/10 border-t border-rose-500/20 text-rose-400 text-sm px-6">{(create.error as Error).message}</div>}
      </form>
    </div>
  );
}

function JobExplorer({ api, headers, onSelectJob }: { api: <T>(p: string) => Promise<T>, headers: any, onSelectJob: (id: string) => void }) {
  const [statuses, setStatuses] = useState<Set<string>>(new Set());
  const [queueFilter, setQueueFilter] = useState<string>("");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  
  const toggleStatus = (s: string) => {
    const next = new Set(statuses);
    if (next.has(s)) next.delete(s); else next.add(s);
    setStatuses(next);
  };

  const statusQuery = statuses.size > 0 ? `&status=${Array.from(statuses).join(",")}` : "";
  const afterQuery = dateFrom ? `&createdAfter=${dateFrom}T00:00:00Z` : "";
  const beforeQuery = dateTo ? `&createdBefore=${dateTo}T23:59:59Z` : "";
  
  const jobs = useQuery({ 
    queryKey: ["jobs", statusQuery, queueFilter, afterQuery, beforeQuery], 
    queryFn: () => api<ApiList<Job>>(`/jobs?limit=50${statusQuery}${queueFilter ? `&queueId=${queueFilter}` : ""}${afterQuery}${beforeQuery}`) 
  });
  const queues = useQuery({ queryKey: ["queues_dropdown"], queryFn: () => api<ApiList<Queue>>("/queues") });

  const ALL_STATUSES = ["queued", "scheduled", "claimed", "running", "completed", "failed", "dead_lettered"];

  return (
    <div className="p-6 flex flex-col h-full gap-4">
      <div className="flex flex-col gap-4 bg-slate-900 border border-slate-800 p-4 rounded-lg shadow-sm">
        <div className="flex flex-wrap gap-4 items-center">
          <label className="flex items-center gap-2 text-sm text-slate-300">
            Queue:
            <select 
              className="bg-slate-800 border border-slate-700 rounded-md h-8 px-2 text-slate-50 focus-ring outline-none"
              value={queueFilter} onChange={(e) => setQueueFilter(e.target.value)}
            >
              <option value="">All Queues</option>
              {(queues.data?.data ?? []).map((q: Queue) => (
                <option key={q.id} value={q.id}>{q.name}</option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-sm text-slate-300">
            Date Range:
            <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="bg-slate-800 border border-slate-700 rounded-md h-8 px-2 text-slate-50 focus-ring outline-none font-mono text-xs" />
            <span className="text-slate-500">to</span>
            <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="bg-slate-800 border border-slate-700 rounded-md h-8 px-2 text-slate-50 focus-ring outline-none font-mono text-xs" />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-slate-300 mr-2">Statuses:</span>
          {ALL_STATUSES.map(s => (
            <button
              key={s}
              onClick={() => toggleStatus(s)}
              className={`px-3 py-1 text-xs font-medium rounded-full border transition-colors focus-ring capitalize ${
                statuses.has(s) ? "bg-slate-700 border-slate-500 text-white" : "bg-slate-800/50 border-slate-700/50 text-slate-400 hover:text-slate-300 hover:border-slate-600"
              }`}
            >
              {s.replace("_", " ")}
            </button>
          ))}
          {jobs.data?.data.length === 0 && (
            <div className="ml-auto flex items-center gap-3">
               <span className="text-slate-400 text-sm">No jobs found.</span>
               <button onClick={() => { setStatuses(new Set()); setQueueFilter(""); setDateFrom(""); setDateTo(""); }} className="text-sm underline text-slate-300 hover:text-white focus-ring">Clear Filters</button>
            </div>
          )}
        </div>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-lg shadow-sm overflow-hidden flex-1">
        <table className="w-full text-left text-sm whitespace-nowrap">
          <thead className="bg-slate-800/50 border-b border-slate-800 text-slate-400 font-medium">
            <tr>
              <th className="px-4 py-3 font-normal">Job ID</th>
              <th className="px-4 py-3 font-normal">Name</th>
              <th className="px-4 py-3 font-normal">Status</th>
              <th className="px-4 py-3 font-normal">Queue</th>
              <th className="px-4 py-3 font-normal">Attempts</th>
              <th className="px-4 py-3 font-normal">Created At</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/50">
            {(jobs.data?.data ?? []).map((job: Job) => {
              const queueName = (queues.data?.data ?? []).find((q: Queue) => q.id === job.queue_id)?.name ?? "Unknown";
              return (
                <tr 
                  key={job.id} 
                  onClick={() => onSelectJob(job.id)}
                  className="hover:bg-slate-800/30 cursor-pointer transition-colors group"
                >
                  <td className="px-4 py-3 font-mono text-slate-300 group-hover:text-white transition-colors">{job.id.slice(0, 8)}</td>
                  <td className="px-4 py-3 text-slate-200">{job.name}</td>
                  <td className="px-4 py-3"><StatusBadge status={job.status} /></td>
                  <td className="px-4 py-3 text-slate-400">{queueName}</td>
                  <td className="px-4 py-3 text-slate-400 font-mono">{job.attempts}/{job.max_attempts}</td>
                  <td className="px-4 py-3 text-slate-400 font-mono">{new Date(job.created_at).toISOString().replace("T", " ").slice(0, 19)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function QueueList({ queues, api, headers }: { queues: Queue[], api: <T>(p: string) => Promise<T>, headers: any }) {
  const client = useQueryClient();
  const toggleQueue = useMutation({
    mutationFn: async (queue: Queue) => {
      const res = await fetch(`${apiUrl}/queues/${queue.id}`, {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ paused: !queue.paused })
      });
      if (!res.ok) throw new Error("Toggle failed");
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ["queues"] }),
    onError: (err: Error) => alert(`Failed to toggle queue: ${err.message}`)
  });

  return (
    <div className="p-6 flex-1">
      <div className="bg-slate-900 border border-slate-800 rounded-lg shadow-sm overflow-hidden h-full">
        <table className="w-full text-left text-sm whitespace-nowrap">
          <thead className="bg-slate-800/50 border-b border-slate-800 text-slate-400 font-medium">
            <tr>
              <th className="px-4 py-3 font-normal">Queue Name</th>
              <th className="px-4 py-3 font-normal">Status</th>
              <th className="px-4 py-3 font-normal text-right">Max Concurrency</th>
              <th className="px-4 py-3 font-normal text-right">Pending Depth</th>
              <th className="px-4 py-3 font-normal text-right">Active</th>
              <th className="px-4 py-3 font-normal text-right">Completed (1h)</th>
              <th className="px-4 py-3 font-normal"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/50">
            {queues.map((q) => (
              <tr key={q.id} className="hover:bg-slate-800/30 transition-colors">
                <td className="px-4 py-3 font-medium text-slate-200">{q.name}</td>
                <td className="px-4 py-3">
                  {q.paused ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border border-slate-400/20 text-slate-400 bg-slate-400/10">Paused</span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border border-emerald-400/20 text-emerald-400 bg-emerald-400/10">Active</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right font-mono text-slate-300">{q.max_concurrency}</td>
                <td className="px-4 py-3 text-right font-mono text-slate-400">{q.pending ?? "-"}</td>
                <td className="px-4 py-3 text-right font-mono text-blue-400">{q.active ?? "-"}</td>
                <td className="px-4 py-3 text-right font-mono text-emerald-400">{q.completed ?? "-"}</td>
                <td className="px-4 py-3 text-right">
                  <button 
                    onClick={() => toggleQueue.mutate(q)}
                    className="text-xs bg-slate-800 hover:bg-slate-700 text-slate-50 border border-slate-700 rounded px-3 py-1.5 focus-ring transition-colors"
                  >
                    {q.paused ? "Resume Queue" : "Pause Queue"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function WorkerStatus({ workers }: { workers: Worker[] }) {
  return (
    <div className="p-6 flex-1">
      <div className="bg-slate-900 border border-slate-800 rounded-lg shadow-sm overflow-hidden h-full">
        <table className="w-full text-left text-sm whitespace-nowrap">
          <thead className="bg-slate-800/50 border-b border-slate-800 text-slate-400 font-medium">
            <tr>
              <th className="px-4 py-3 font-normal">Worker ID</th>
              <th className="px-4 py-3 font-normal">Status</th>
              <th className="px-4 py-3 font-normal text-right">In Flight / Concurrency</th>
              <th className="px-4 py-3 font-normal text-right">Last Heartbeat</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/50">
            {workers.map((w) => {
              const lastSeen = w.last_seen_at ? new Date(w.last_seen_at) : null;
              const isStale = lastSeen && (Date.now() - lastSeen.getTime() > 30000);
              
              return (
                <tr key={w.id} className="hover:bg-slate-800/30 transition-colors">
                  <td className="px-4 py-3 font-mono text-slate-300">{w.id}</td>
                  <td className="px-4 py-3">
                    {isStale || w.status === 'stale' || w.status === 'dead' ? (
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium border border-rose-400/20 text-rose-400 bg-rose-400/10">
                        <span className="w-1.5 h-1.5 rounded-full bg-rose-500"></span> Stale
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium border border-emerald-400/20 text-emerald-400 bg-emerald-400/10">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span> Online
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-slate-300">
                    {w.in_flight ?? 0} <span className="text-slate-500">/ {w.concurrency}</span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-slate-400">
                    {lastSeen ? lastSeen.toISOString().replace("T", " ").slice(0, 19) : "Never"}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MetricsDashboard({ metrics }: { metrics: any }) {
  if (!metrics) return <div className="p-6 text-slate-500">Loading metrics...</div>;
  
  return (
    <div className="p-6 grid grid-cols-1 lg:grid-cols-2 gap-6 h-full content-start">
      <div className="bg-slate-900 border border-slate-800 rounded-lg p-5 shadow-sm col-span-1 lg:col-span-2">
        <h3 className="text-sm font-medium text-slate-200 mb-6 flex items-center gap-2"><Activity size={16}/> Throughput (Last 24 Hours)</h3>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={metrics.throughput ?? []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
              <XAxis dataKey="bucket" tickFormatter={(v) => new Date(v).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} stroke="#64748B" fontSize={12} tickLine={false} axisLine={false} minTickGap={30} />
              <YAxis allowDecimals={false} stroke="#64748B" fontSize={12} tickLine={false} axisLine={false} />
              <RechartsTooltip contentStyle={{ backgroundColor: '#1E293B', border: '1px solid #334155', borderRadius: '6px', color: '#F8FAFC' }} itemStyle={{ color: '#F8FAFC' }} />
              <Area type="stepAfter" dataKey="completed" name="Completed Jobs" stroke="#10B981" fill="#10B981" fillOpacity={0.1} strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
      
      <div className="bg-slate-900 border border-slate-800 rounded-lg p-5 shadow-sm">
        <h3 className="text-sm font-medium text-slate-200 mb-6 flex items-center gap-2"><AlertCircle size={16} className="text-rose-400"/> Failure Rate (Last 24 Hours)</h3>
        <div className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={metrics.throughput ?? []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
              <XAxis dataKey="bucket" tickFormatter={(v) => new Date(v).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} stroke="#64748B" fontSize={12} tickLine={false} axisLine={false} minTickGap={30} />
              <YAxis allowDecimals={false} stroke="#64748B" fontSize={12} tickLine={false} axisLine={false} />
              <RechartsTooltip contentStyle={{ backgroundColor: '#1E293B', border: '1px solid #334155', borderRadius: '6px', color: '#F8FAFC' }} itemStyle={{ color: '#F8FAFC' }} />
              <Area type="stepAfter" dataKey="failed" name="Failed Jobs" stroke="#F43F5E" fill="#F43F5E" fillOpacity={0.1} strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-lg p-5 shadow-sm">
        <h3 className="text-sm font-medium text-slate-200 mb-6 flex items-center gap-2"><Briefcase size={16} className="text-cyan-400"/> Queue Depth Trend (Jobs created hourly)</h3>
        <div className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={metrics.depthTrend ?? []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
              <XAxis dataKey="bucket" tickFormatter={(v) => new Date(v).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} stroke="#64748B" fontSize={12} tickLine={false} axisLine={false} minTickGap={30} />
              <YAxis allowDecimals={false} stroke="#64748B" fontSize={12} tickLine={false} axisLine={false} />
              <RechartsTooltip contentStyle={{ backgroundColor: '#1E293B', border: '1px solid #334155', borderRadius: '6px', color: '#F8FAFC' }} itemStyle={{ color: '#F8FAFC' }} />
              <Area type="stepAfter" dataKey="pending" name="Jobs Enqueued" stroke="#06B6D4" fill="#06B6D4" fillOpacity={0.1} strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

function JobDetailPanel({ jobId, onClose, api, headers }: { jobId: string, onClose: () => void, api: <T>(p: string) => Promise<T>, headers: any }) {
  const client = useQueryClient();
  const { data: jobRes } = useQuery({ 
    queryKey: ["job", jobId], 
    queryFn: () => api<{data: Job}>(`/jobs/${jobId}`)
  });
  
  const retryJob = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${apiUrl}/jobs/${jobId}/retry`, { method: "POST", headers });
      if (!res.ok) throw new Error("Retry failed");
    },
    onSuccess: () => client.invalidateQueries(),
    onError: (err: Error) => alert(`Failed to retry job: ${err.message}`)
  });

  const job = jobRes?.data;

  const renderTimeline = (job: Job) => {
    type StateNode = { name: string, active: boolean, color: string, time?: string, delta?: string };
    
    // Calculate deltas between consecutive timestamps
    const getDelta = (t1?: string, t2?: string) => {
      if (!t1 || !t2) return undefined;
      const d = new Date(t2).getTime() - new Date(t1).getTime();
      if (d < 1000) return `+${d}ms`;
      if (d < 60000) return `+${(d / 1000).toFixed(1)}s`;
      return `+${Math.floor(d / 60000)}m`;
    };

    const states: StateNode[] = [
      { name: "Queued", active: true, color: "bg-slate-400", time: job.created_at }
    ];
    
    if (job.status === 'scheduled') {
      states.push({ name: "Scheduled", active: true, color: "bg-cyan-500", time: job.run_at, delta: getDelta(job.created_at, job.run_at) });
    }

    if (job.claimed_at) {
      states.push({ name: "Claimed", active: true, color: "bg-blue-400", time: job.claimed_at, delta: getDelta(states[states.length-1].time, job.claimed_at) });
    } else if (["claimed", "running", "completed", "failed", "dead_lettered"].includes(job.status)) {
      states.push({ name: "Claimed", active: true, color: "bg-blue-400" });
    }

    if (job.started_at) {
      states.push({ name: "Running", active: true, color: "bg-blue-500", time: job.started_at, delta: getDelta(states[states.length-1].time, job.started_at) });
    } else if (["running", "completed", "failed", "dead_lettered"].includes(job.status)) {
      states.push({ name: "Running", active: true, color: "bg-blue-500" });
    }
    
    if (job.completed_at) {
      states.push({ name: "Completed", active: true, color: "bg-emerald-500", time: job.completed_at, delta: getDelta(states[states.length-1].time, job.completed_at) });
    } else if (job.failed_at) {
      states.push({ name: job.status === "dead_lettered" ? "Dead Lettered" : "Failed", active: true, color: job.status === "dead_lettered" ? "bg-amber-500" : "bg-rose-500", time: job.failed_at, delta: getDelta(states[states.length-1].time, job.failed_at) });
    } else if (job.status === "completed") {
      states.push({ name: "Completed", active: true, color: "bg-emerald-500" });
    }

    return (
      <div className="relative pl-6 space-y-6 before:absolute before:inset-0 before:ml-[11px] before:-translate-x-px md:before:mx-auto md:before:translate-x-0 before:h-full before:w-0.5 before:bg-gradient-to-b before:from-slate-700 before:to-transparent mt-4">
        {states.map((state, i) => (
          <div key={i} className="relative flex items-center gap-4 group">
            <div className={`absolute -left-6 w-3 h-3 rounded-full border-2 border-slate-900 ${state.active ? state.color : 'bg-slate-700'} ${state.name.toLowerCase() === job.status.replace("_", " ") ? 'ring-4 ring-slate-800' : ''} z-10 transition-all`}></div>
            <div className="flex-1 flex justify-between items-center bg-slate-900 border border-slate-800 rounded p-3">
              <div className="flex flex-col">
                <span className={`text-sm ${state.active ? 'text-slate-200' : 'text-slate-500'}`}>{state.name}</span>
                {state.delta && <span className="font-mono text-[10px] text-slate-500 tracking-wider">Delta: {state.delta}</span>}
              </div>
              {state.time && <span className="font-mono text-xs text-slate-400">{new Date(state.time).toISOString().replace("T", " ").slice(0, 23)}</span>}
            </div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="absolute inset-y-0 right-0 w-full sm:w-[500px] bg-slate-900 border-l border-slate-800 shadow-2xl flex flex-col transform transition-transform duration-300 z-50">
      <div className="h-14 border-b border-slate-800 flex items-center justify-between px-6 bg-slate-900/95 backdrop-blur z-10">
        <h2 className="text-slate-50 font-medium">Job Details</h2>
        <button onClick={onClose} className="text-slate-400 hover:text-white focus-ring rounded p-1"><X size={18}/></button>
      </div>
      
      {job ? (
        <div className="flex-1 overflow-auto p-6 flex flex-col gap-8">
          
          <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-4">
              <h3 className="text-lg font-medium text-white break-all leading-tight">{job.name}</h3>
              <div className="shrink-0 pt-0.5"><StatusBadge status={job.status} /></div>
            </div>
            <span className="font-mono text-xs text-slate-400 bg-slate-800/50 p-1.5 rounded w-fit border border-slate-800">ID: {job.id}</span>
          </div>

          {job.status === "dead_lettered" && (
            <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-lg flex items-start gap-3">
              <AlertCircle className="text-amber-500 shrink-0 mt-0.5" size={16} />
              <div className="flex-1">
                <h4 className="text-sm font-medium text-amber-500">Job Dead Lettered</h4>
                <p className="text-xs text-amber-500/80 mt-1 mb-3">Webhook failed after {job.attempts} attempts.</p>
                <button 
                  onClick={() => retryJob.mutate()} 
                  disabled={retryJob.isPending}
                  className="bg-white text-slate-900 hover:bg-slate-100 px-3 py-1.5 rounded text-sm font-medium focus-ring transition-colors disabled:opacity-50"
                >
                  {retryJob.isPending ? "Retrying..." : "Retry Job"}
                </button>
              </div>
            </div>
          )}

          <div>
            <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Execution Lifecycle</h4>
            {renderTimeline(job)}
          </div>

          <div className="grid gap-2">
            <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Payload</h4>
            <div className="bg-[#0B1120] border border-slate-800 rounded-lg p-4 overflow-x-auto">
              <pre className="font-mono text-xs text-slate-300 m-0">
                {JSON.stringify(job.payload, null, 2)}
              </pre>
            </div>
          </div>

          {job.last_error && (
            <div className="grid gap-2">
              <h4 className="text-xs font-semibold text-rose-500/70 uppercase tracking-wider">Last Error</h4>
              <div className="bg-rose-500/5 border border-rose-500/10 rounded-lg p-4">
                <pre className="font-mono text-xs text-rose-400 whitespace-pre-wrap m-0 break-all">
                  {job.last_error}
                </pre>
              </div>
            </div>
          )}

        </div>
      ) : (
        <div className="flex-1 grid place-items-center text-slate-500 text-sm">Loading...</div>
      )}
    </div>
  );
}

function CreateQueueModal({ onClose, headers }: { onClose: () => void, headers: any }) {
  const client = useQueryClient();
  const [name, setName] = useState("New Queue");
  const [projectId, setProjectId] = useState<string>("");
  const [maxConcurrency, setMaxConcurrency] = useState(5);
  const [paused, setPaused] = useState(false);
  
  const { data: projectsData, isLoading: isLoadingProjects } = useQuery({
    queryKey: ["projects"],
    queryFn: async () => {
      const res = await fetch(`${apiUrl}/projects`, { headers });
      if (!res.ok) throw new Error("Failed to fetch projects");
      return res.json();
    }
  });

  const projects = projectsData?.data || [];

  const createQueue = useMutation({
    mutationFn: async () => {
      if (!projectId) throw new Error("No project found to attach queue to.");
      
      const res = await fetch(`${apiUrl}/queues`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          projectId,
          name,
          maxConcurrency: Number(maxConcurrency),
          paused
        })
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`Failed to create queue: ${res.status} ${body}`);
      }
    },
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["queues"] });
      client.invalidateQueries({ queryKey: ["queues_dropdown"] });
      onClose();
    },
    onError: (err) => alert(err.message)
  });

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <form 
        onSubmit={(e) => { e.preventDefault(); createQueue.mutate(); }}
        className="bg-slate-900 border border-slate-800 rounded-lg p-6 w-full max-w-md shadow-2xl flex flex-col gap-6"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-slate-50 font-medium text-lg">Create New Queue</h2>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white focus-ring rounded p-1"><X size={18}/></button>
        </div>
        
        <label className="flex flex-col gap-2 text-sm text-slate-300">
          Queue Name
          <input 
            type="text" required value={name} onChange={e => setName(e.target.value)}
            className="bg-slate-800 border border-slate-700 rounded-md h-10 px-3 text-slate-50 focus-ring outline-none"
          />
        </label>

        <label className="flex flex-col gap-2 text-sm text-slate-300">
          Project
          <select 
            required value={projectId} onChange={e => setProjectId(e.target.value)}
            className="bg-slate-800 border border-slate-700 rounded-md h-10 px-3 text-slate-50 focus-ring outline-none"
            disabled={isLoadingProjects}
          >
            <option value="" disabled>Select a project...</option>
            {projects.map((p: any) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
        
        <label className="flex flex-col gap-2 text-sm text-slate-300">
          Max Concurrency
          <input 
            type="number" min={1} required value={maxConcurrency} onChange={e => setMaxConcurrency(Number(e.target.value))}
            className="bg-slate-800 border border-slate-700 rounded-md h-10 px-3 text-slate-50 focus-ring outline-none font-mono"
          />
        </label>
        
        <label className="flex items-center gap-3 text-sm text-slate-300">
          <input 
            type="checkbox" checked={paused} onChange={e => setPaused(e.target.checked)}
            className="w-4 h-4 rounded border-slate-700 bg-slate-800 text-indigo-500 focus-ring"
          />
          Start Paused
        </label>

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-800 mt-2">
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white px-4 py-2 rounded text-sm focus-ring transition-colors">Cancel</button>
          <button type="submit" disabled={createQueue.isPending} className="bg-white text-slate-900 hover:bg-slate-100 font-medium px-4 py-2 rounded text-sm focus-ring transition-colors disabled:opacity-50">
            {createQueue.isPending ? "Creating..." : "Create Queue"}
          </button>
        </div>
      </form>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
