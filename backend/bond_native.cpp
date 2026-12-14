// Upper bound for a shared outfit. Relax COST, retain mandatory and crown counts.
using I = long long;
template<class T> T maximum(T a,T b){return a>b?a:b;}
struct Top {
    I a[5]{};
    void push(I x) {
        for (auto &v:a) {
            if (x <= v) continue;
            I t=x; x=v; v=t;
        }
    }
    I sum(int n) const {
        I r=0;
        for(int i=0;i<n;i++) r+=a[i];
        return r;
    }
};
extern "C" __declspec(dllexport) I outfit_bound_v1(
    const I* data, int rows, int stride, const int* cards, int count,
    int front, int back, int frontSeats, int seats, int source, int minCrowns) {
    Top optional[2], increments;
    I forced=0;
    int used[2]{};
    for(int i=0;i<rows;++i,data+=stride) {
        const int copies=int(data[0]), crown=int(data[1]);
        I rate=data[3]+source, flat=data[4];
        for(int j=0;j<count;j++){
            rate+=data[cards[j]];
            flat+=data[cards[j]+1];
        }
        I factor=1000+(rate<5000?rate:5000);
        I lower=data[5] ? back*factor/1000+flat : 0;
        I delta=data[5] ? front*factor/1000+flat-lower : 0;
        for(int j=0;j<copies;j++) {
            increments.push(delta);
            if(data[2]) {forced+=lower; ++used[crown];}
            else optional[crown].push(lower);
        }
    }
    I best=0;
    for(int nc=maximum(used[1],minCrowns);nc<=seats-used[0];nc++)
        best=maximum(best,forced+optional[1].sum(nc-used[1])+optional[0].sum(seats-nc-used[0]));
    return best+increments.sum(frontSeats);
}
